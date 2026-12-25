# Architecture

SagaShelf is one full-stack app: server-rendered pages, API routes and webhooks in a single Cloudflare Worker, backed by Postgres and a few third-party services. This page is the overview. The reasons behind each choice are in the [decision records](adr/README.md).

## Legend

Green boxes exist today. Gray dashed boxes are designed and ticketed but not built yet.

## 1. System overview

```mermaid
flowchart LR
  user["Visitor's browser"]

  subgraph cf["Cloudflare"]
    edge["Edge: DNS, TLS, WAF, bot rules<br/>dashboard setup, SAG-7"]
    subgraph worker["Worker: sagashelf"]
      ssr["Server-rendered pages and resource routes<br/>app/routes"]
      srv["server/: env, database, providers, services"]
      cron["scheduled handler<br/>3 Cron Triggers"]
    end
  end

  neon[("Neon Postgres<br/>Drizzle, SAG-9")]
  clerk["Clerk accounts<br/>sessions (SAG-10), user webhook (SAG-11)"]
  providers["Data providers<br/>TMDB, Open Library, MangaDex, Wikidata,<br/>TVmaze, Google Books and MangaUpdates built<br/>(SAG-13, 14, 66, 16, 90, 67, 327)"]
  discord["Discord webhooks<br/>SAG-27"]
  sentry["Sentry errors<br/>no message, no person (SAG-260)"]
  gh["GitHub<br/>repository, Actions, ruleset"]

  user --> edge --> ssr
  ssr --> srv
  srv --> neon
  srv --> providers
  user -. sign-in .-> clerk
  clerk -. webhooks .-> ssr
  cron --> srv
  srv --> discord
  srv -. "errors, when SENTRY_DSN is set" .-> sentry
  gh -. "push to main, pull requests" .-> cf

  classDef built fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef planned fill:#f3f4f6,stroke:#6b7280,stroke-dasharray:4 3,color:#374151
  class user,edge,ssr,srv,cron,neon,clerk,gh,discord,sentry built
  class providers planned
```

The Worker serves the pages (search, title pages, the sagas and their curation screen for the administrator, the moderation panel for the administrator ([ADR-039](adr/039-moderation-panel.md), [ADR-040](adr/040-warn-suspend-ban.md)), the recommendations, the library, the statistics, the settings, the public profiles of people ([ADR-031](adr/031-social-graph.md)), the feed at `/social` with its likes, in two tabs: the people a person follows and everyone, which shows only what a stranger may see ([ADR-055](adr/055-feed-and-likes.md), [ADR-062](adr/062-feed-tabs.md)), the reviews of a title on its page and their form at `/library/:mediaId/review` ([ADR-053](adr/053-review-anti-abuse.md), [ADR-056](adr/056-review-likes-and-order.md)), sign-in and the legal pages), the image proxy, `/api/health` and `/api/health/database` (the second one asks the database, and a monitor calls it once a day), `/api/locale`, `/api/errors` (where a page reports an error of its own scripts) and the Clerk webhook, and adds security headers (including a CSP with a nonce for pages) to every response. The edge settings are steps in the dashboard ([edge setup](edge-setup.md), [ADR-011](adr/011-edge-security-and-domain.md)). Where the Worker has a `SENTRY_DSN`, an error nobody handled, a failed job and the errors pages report go to Sentry with their name, frames and kind of page, never their message or the person ([ADR-087](adr/087-error-capture-with-sentry.md)). `server/` holds the validated environment module, the database, the providers, the search and the jobs. TMDB (movies, series and anime), Open Library (books) and MangaDex (manga) are the data providers built; the last two are switched on by a variable. Wikidata is not a provider of titles: a job looks each title up and keeps which other formats of the same story it has ([ADR-025](adr/025-wikidata.md), SAG-16, switched on by `WIKIDATA_ENABLED`). The others are planned. The `scheduled` handler has three Cron Triggers, all inside one window of each hour so the database wakes once ([ADR-090](adr/090-cron-window.md), SAG-331): the first runs every 6 hours, at minute 10, and refreshes the titles that are close to the 6 months TMDB allows ([ADR-007](adr/007-background-work-cron-and-outbox.md), SAG-54), then looks up to 20 titles up in Wikidata and brings the curated sagas into the database ([ADR-026](adr/026-sagas.md), SAG-25), and the second, ten minutes later, asks TVmaze for the next episode of the series ([ADR-027](adr/027-tvmaze-next-episode.md), SAG-90, switched on by `TVMAZE_ENABLED`) and MangaUpdates for the number of volumes of the manga ([ADR-080](adr/080-mangaupdates.md), SAG-327, switched on by `MANGAUPDATES_ENABLED`) and, because it always runs, rolls up the analytics of the days that are over and deletes the raw events past 13 months ([ADR-050](adr/050-analytics-collector.md), SAG-24); and the hourly one, at a quarter past, tells people about the episodes that have come out, in a Discord message and in the inbox of the app at `/notifications` ([ADR-030](adr/030-new-episode-alerts.md), SAG-28, SAG-102) and delivers the events of the outbox to the Discord webhooks that people connect in their settings ([ADR-029](adr/029-discord-webhooks.md), SAG-27, switched on by `WEBHOOKS_ENABLED`), and then, in the same invocation, saves the titles that a big import left waiting, up to 300 a run shared between the people who wait and inside the daily budget of new titles, and tells the person in the inbox when the import ends ([ADR-047](adr/047-import-queue.md), SAG-241, SAG-242).

## 2. Life of a request

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant W as Worker
  participant M as i18next middleware
  participant R as Route loader

  B->>W: GET /es/trending with Cookie and Accept-Language
  W->>M: root middleware runs first
  M->>M: a public page takes the language of its address (bare is English, /es is Spanish)
  M->>M: any other page takes the cookie, else Accept-Language, else Spanish
  M->>R: continue with the language and an i18next instance in context
  R-->>W: loader data with translated title and description
  W-->>B: HTML with lang set and Vary on Cookie and Accept-Language
  Note over B,W: Clerk session check runs after i18next. Protected routes use requireUser and requireRole (SAG-10)

  B->>W: POST /api/locale with language and redirectTo
  W->>W: check Origin, validate with Zod, allow only paths on this site
  W->>W: a signed-in person: also save the language of the account (SAG-215)
  W-->>B: 303 to the page in that language (a public page) or the same page, with Set-Cookie locale
```

See [ADR-008](adr/008-i18n-spanish-default.md) and [ADR-075](adr/075-one-address-per-language.md) (one address per language for the public pages; the bare home sends a person who chose or asks for Spanish to `/es`) for the language rules and [ADR-006](adr/006-security-model.md) for the checks applied to every state-changing route.

## 3. Search pipeline (built for TMDB, see [ADR-004](adr/004-search-strategy.md))

```mermaid
flowchart TD
  q["Query and selected type"] --> n["Normalize: one text to compare, one for the providers<br/>Latin and Greek accents ignored, other marks kept"]
  n --> l["Search Postgres: tsvector and pg_trgm"]
  l --> enough{"Enough good hits?"}
  enough -- yes --> ans["Answer, target p95 under 150 ms"]
  enough -- no --> cache{"In the edge cache?"}
  cache -- hit --> ans
  cache -- miss --> fan["Parallel fan-out to the providers of that type<br/>timeout about 2.5 s each, circuit breaker"]
  fan --> merge["Merge, de-duplicate, rank"]
  merge --> part["Return what arrived by about 3 s<br/>and mark sources that did not answer"]
  merge --> keep["Persist only items a user opens or adds,<br/>within each provider's terms"]
  keep -.-> l

  classDef built fill:#d1fae5,stroke:#047857,color:#064e3b
  class q,n,l,enough,ans,cache,fan,merge,part,keep built
```

Providers by type: movies, series and anime use TMDB. Books use Open Library, with Google Books as a display-only fallback when Open Library fails or finds nothing ([ADR-073](adr/073-google-books-fallback.md)). Manga uses MangaDex plus the book providers. Details and the constraints that come from each provider's terms are in [ADR-004](adr/004-search-strategy.md) and [ADR-005](adr/005-providers-and-licensing.md).

## 4. Outbox and outgoing webhooks (planned)

```mermaid
sequenceDiagram
  participant U as User action
  participant DB as Postgres
  participant C as Cron handler, hourly (a test is sent at once)
  participant D as Discord webhook

  U->>DB: change plus outbox event in one transaction
  C->>DB: episodes that came out: mark them and queue one message per endpoint, in one statement (SAG-28)
  C->>DB: read pending events
  C->>D: POST the message, never following a redirect
  alt delivered
    D-->>C: 2xx
    C->>DB: mark delivered and log the delivery
  else rate limited or server error
    D-->>C: 429 or 5xx
    C->>DB: schedule a retry with backoff and jitter
  else permanent failure
    D-->>C: 401, 403, 404 or 410
    C->>DB: log it and turn the endpoint off at once (5 other failures in a row also do)
  end
```

See [ADR-007](adr/007-background-work-cron-and-outbox.md), [ADR-029](adr/029-discord-webhooks.md) and [ADR-030](adr/030-new-episode-alerts.md).

## 5. Data model

```mermaid
erDiagram
  USERS ||--o{ LIBRARY_ENTRIES : tracks
  MEDIA_ITEMS ||--o{ LIBRARY_ENTRIES : "is tracked in"
  MEDIA_ITEMS ||--o{ MEDIA_EXTERNAL_IDS : "is known by"
  MEDIA_ITEMS ||--o{ MEDIA_PARTS : "has episodes or volumes"
  SAGAS ||--o{ SAGA_WIKIDATA_MEMBERS : "groups, by Wikidata item"
  USERS ||--o{ FOLLOWS : "follows or is followed"
  USERS ||--o{ LISTS : owns
  LISTS ||--o{ LIST_ITEMS : contains
  USERS ||--o{ WEBHOOK_ENDPOINTS : configures
  WEBHOOK_ENDPOINTS ||--o{ WEBHOOK_DELIVERIES : "has deliveries"
  OUTBOX ||--o{ WEBHOOK_DELIVERIES : produces
  MEDIA_ITEMS ||--o| CUSTOM_ENTRIES : "can be a"
  USERS ||--o{ CUSTOM_ENTRIES : creates
  USERS ||--o{ BLOCKS : blocks
  USERS ||--o{ FOLLOW_REQUESTS : "asks to follow"
  USERS ||--o{ ACTIVITY : does
  ACTIVITY ||--o{ LIKES : gets
  USERS ||--o{ LIKES : gives
  USERS ||--o{ REVIEWS : writes
  MEDIA_ITEMS ||--o{ REVIEWS : "is reviewed in"
  REVIEWS ||--|| ACTIVITY : "is announced by"
  USERS ||--o{ REPORTS : files
  USERS ||--o{ AUDIT_LOG : "acts in"

  USERS {
    uuid id
    string clerk_id "unique"
    string email_canonical "unique"
    string locale
    string privacy "public, friends or private"
  }
  MEDIA_EXTERNAL_IDS {
    uuid media_id
    string provider
    string external_id "unique with provider"
  }
  LIBRARY_ENTRIES {
    uuid user_id
    uuid media_id "unique with user_id"
    string status
    int progress
    string progress_unit "pages, chapters or volumes; empty for episodes"
    int progress_total "set by the person; empty for episodes"
  }
```

All 20 tables of SAG-9 exist but `saga_members`, dropped unused in SAG-195 (the works of a saga are `saga_wikidata_members`, ADR-026): users, the catalog, sagas, the library, lists and custom titles, social, moderation, and the outbox and webhook tables. The four analytics tables of SAG-24 and SAG-254 (`analytics_events`, `analytics_salts`, `analytics_daily` and `analytics_vitals_daily`, [ADR-050](adr/050-analytics-collector.md)) came later, and so did `saga_suggestions`, the works people suggest for a saga (SAG-93, [ADR-079](adr/079-suggested-saga-works.md)). Only the main tables and relations are drawn; the full list and the rules their constraints enforce are in [ADR-002](adr/002-data-postgres-neon-drizzle.md).

## 6. From a change to production

```mermaid
flowchart LR
  hooks["Local hooks<br/>lint-staged and commitlint"] --> dev["Branch and pull request"]
  dev --> ci["GitHub Actions<br/>Quality, E2E, Lighthouse, PR title,<br/>gitleaks, CodeQL, dependency review, npm audit"]
  dev --> prev["Cloudflare Workers Builds<br/>preview URL for the branch"]
  ci --> rule{"Ruleset: all required checks pass?"}
  prev --> rule
  rule -- yes --> merge["Squash merge to main"]
  merge --> prod["Cloudflare Workers Builds<br/>production deploy"]

  classDef built fill:#d1fae5,stroke:#047857,color:#064e3b
  class hooks,dev,ci,prev,rule,merge,prod built
```

See [ADR-010](adr/010-ci-cd-and-repository-rules.md).

## Environments

| Environment | Where                                  | `APP_ENV`     | Notes                                                      |
| ----------- | -------------------------------------- | ------------- | ---------------------------------------------------------- |
| Local       | `npm run dev`, <http://localhost:5173> | `production`* | Create `.dev.vars` with `APP_ENV=development` to change it |
| Preview     | One URL per branch from Workers Builds | `preview`     | Publicly reachable for now                                 |
| Staging     | `sagashelf-staging` on `workers.dev`   | `staging`     | Built from `main`, own Neon branch, `noindex` (ADR-065)    |
| Production  | <https://sagashelf.app>                | `production`  | `www` redirects to the apex domain (SAG-7)                 |

\* The default value comes from `wrangler.jsonc`. `APP_ENV` is read in one place: in `production`, a request to any `*.workers.dev` host (a version preview URL of production) is answered with a `301` to the domain (`apexRedirectUrl`, SAG-210, ADR-011); production's fixed `workers.dev` address is off. Every other Worker response from a `*.workers.dev` host (staging, previews) says `X-Robots-Tag: noindex, nofollow`.

## Limits that shape the design

The account is on Workers Paid since 2026-12-15 ([ADR-088](adr/088-workers-paid.md); the Free plan of [ADR-001](adr/001-runtime-react-router-on-workers.md) allowed 10 ms of CPU, 50 subrequests and 5 Cron Triggers). Limits read on 2026-12-16:

- 30 s of CPU time per HTTP request and per Cron Trigger invocation by default (15 min for a Cron Trigger every hour or less often); `wrangler.jsonc` sets no `limits.cpu_ms`
- 10,000 subrequests per invocation, and Cache API calls count toward it
- 1,000 Cron Triggers per account, 128 MB of memory per isolate, and `waitUntil()` work can run for up to 30 seconds after the response
- An account spending limit: when usage charges reach it, every Worker of the account answers error 1103 until the next billing period

## Three things to know when writing end-to-end tests

Found while stabilizing the flaky tests (SAG-53, 2026-10-27; SAG-69, 2026-10-28; SAG-72, 2026-10-29). The e2e tests run the production build on Miniflare, the local copy of the Workers runtime.

- **The local rate limiter counts in windows fixed to the clock.** Miniflare resets the count at every minute (it was read in `miniflare/dist/src/workers/ratelimit/ratelimit-object.worker.js`), unlike the edge, which is only eventually consistent. A burst can fall in two windows, so a test of a limit of N must send `2N + 1` requests: in at most two windows, one of them gets more than N. A burst of `1.5N` passed or failed depending on the second of the minute in which it ran.
- **An answer given before the body of a POST is read breaks the connection to Miniflare.** The next requests answer 500 (`TypeError: fetch failed`). The CI has no Clerk keys, so every POST to an account route is refused before its body is read. SAG-53 first fixed it route by route (`requireUser` called `drainBody` before it refused, and each action that answered early for another reason, such as a rate limit or a body too big, read the body first), but that could not cover the refusals given **before** our code runs: React Router refuses a form with a foreign `Origin` on its own. So the Worker entry (`workers/app.ts`) wraps the whole handler in `answerAndDrain` (`server/http/drain-after.ts`), which reads and drops the body that is left, whatever answered (SAG-69). That makes the copies redundant, and SAG-73 removed them: a route, `requireUser` and `readAdminWrite` refuse without reading the body, and `app/architecture.test.ts` fails if a route writes its own drain again. `e2e/connection.spec.ts` keeps it: it sends a refused POST and a GET over **one** connection, which failed every time before the fix, whereas a test that opens its own connections fails only now and then. On the edge none of this has any effect, so it was invisible in production.
- **Each run is its own caller for the rate limiters.** The limiters count per `CF-Connecting-IP`, which Cloudflare sets at the edge and no test sent, so every test was the same caller, "unknown", and two runs within a minute shared the budget of 60 searches. Six short runs in a row of `e2e/search.spec.ts` failed in two of them with a 429 (seen as `Cache-Control: private` instead of `private, no-store`); twelve repetitions in one run failed 41 tests. `playwright.config.ts` now makes one caller per run (`E2E_CALLER`, kept in the environment so the workers share it) and sends it as `extraHTTPHeaders`. A header that a test writes itself wins, as the burst test does with its own caller. After the change, fourteen short runs in a row had no 429, and two full runs in a row passed. Repeating a test many times **inside one run** still shares that run's budget (`--repeat-each` above about 5 on the search tests), and starting and stopping the preview server many times in a few seconds can refuse a connection once in a while.

## Folder map

| Path                            | What lives there                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| `app/routes`                    | Pages and resource routes (`api.*`, `webhooks.*`), declared in `app/routes.ts`            |
| `app/components`, `app/lib`     | Code that is safe for the browser. Lint forbids importing `server/` here                  |
| `app/locales`, `app/middleware` | UI text in Spanish and English, and the per-request language selection                    |
| `server/`                       | Environment, database, providers, services and jobs. Never imported by the browser bundle |
| `server/testing`                | The shared MSW mock server used by all tests                                              |
| `workers/app.ts`                | The Worker entry with the `fetch` and `scheduled` handlers                                |
| `e2e`                           | Playwright tests                                                                          |
| `docs`                          | This page and the decision records                                                        |
