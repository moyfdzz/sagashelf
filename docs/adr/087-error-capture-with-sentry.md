# ADR-087: Errors go to Sentry through the Worker, without their message

- **Status:** Accepted
- **Date:** 2026-12-10
- **Implementation:** Done in code (SAG-260); the owner creates the project and sets `SENTRY_DSN`
- **Tickets:** SAG-260, SAG-134, SAG-24
- **Related:** [ADR-006](006-security-model.md), [ADR-009](009-analytics-cookieless.md), [ADR-050](050-analytics-collector.md)

## Context

Until now an error nobody handled was written to the Worker log as one line (`request.failed`, SAG-134) and nobody was told. The uptime monitors (SAG-260, `docs/edge-setup.md` section 17) say when the site is down, not when a page fails for some people. SAG-260 asked for error capture with the free plan of Sentry, on the Worker and in the browser, with personal data scrubbed, no session replay, and Global Privacy Control respected as the tracker respects it.

An error can carry the values it was working with: Drizzle puts `params: <values>` in the message of a failed statement, and those values are private notes, usernames and the address of a Discord webhook (a secret). The log line already leaves the message out for that reason.

Sentry's free plan (Developer) is for one user, with about 5,000 errors a month according to several third-party summaries read on 2026-12-10 (bugsink.com, activepieces.com); Sentry's own pricing page lists the plan as free for one user with error monitoring and email alerts. Read the number on sentry.io/pricing before relying on it. (Update of SAG-345: the owner saw 5,000 errors a month for the Developer plan in Sentry on 2026-12-16; [edge setup](../edge-setup.md) section 17.)

## Decision

- **The Worker uses `@sentry/cloudflare`** (`withSentry` in `workers/app.ts`). With no valid `SENTRY_DSN` (CI, previews, local development) it is off and sends nothing. The DSN is a Workers secret of production and staging; a malformed one leaves Sentry off and the site up, instead of failing `server/env.ts`.
- **What reaches Sentry is rebuilt from a short list** (`scrubEvent` in `server/errors/sentry.ts`): the name of the error, its frames (only lines of a script, by the script's name without its folders, the function name when it is one), how it was caught, and the tags we set (`source`, `path`, `status`, `pg_code`, `job`, `kind`). **Never the message**, the request, its headers or cookies, the person, the breadcrumbs, the context or anything an integration added. The SDK is also told to collect none of that (`dataCollection`), keeps no breadcrumbs and only the integrations that add nothing (dedupe, filters, linked errors). No tracing, so no spans either.
- **The page is the kind of page, never the path**: `/u/:username`, as the tracker names it (`pageOf`, ADR-050). A query is never sent.
- **Three sources**, each sent by `server/errors/report.ts` with a `source` tag: an error nobody handled on the server (`handleError`, only an answer of 500 or more, and what the Worker's own steps throw outside React Router), a scheduled job that failed (next to `job.failed`), and an error of a page. The SDK also captures by itself what a handler throws; `scrubEvent` drops every event without our `source`, so nothing skips the rules below. A value that is not an error goes as an event of its kind with no frames, so different failures are not grouped by the frames of the reporter.
- **The browser talks only to our site** (option A of the plan): a small reporter, loaded after the page has hydrated from a chunk of its own, sends the name, the frames of our own `/assets/` scripts and the page to `/api/errors`, and the Worker sends it on with `captureEvent`. The Content Security Policy keeps `connect-src 'self'` (the ticket's "add the Sentry origin to one directive" is not needed), no page loads Sentry's browser SDK (about 25 to 30 KB gzipped on every page), and an ad blocker does not stop it. `/api/errors` checks the size, requires the site's own `Origin` (a browser sends it with every POST, a beacon too), has its own count in the limiter of the writes (30 a minute per address and location), takes a strict schema, and a page sends at most 5 reports per load, each error once. An error of a loader or an action on the server reaches the browser as "Unexpected Server Error"; the page does not report it, since `handleError` already sent it with its real frames.
- **A visitor who asked not to be tracked is not reported**: Do Not Track or Global Privacy Control in the browser (the reporter does not start) and in the headers (the route and `handleError` send nothing). Robots and headless browsers are not reported from the browser.
- **`/privacy`** (es and en) lists Sentry among the providers and says what it receives.

## Consequences

- An error's message is not in Sentry, so the name, the frames, the page and the Postgres code must be enough to find it; the Worker log has the same line. Grouping works on the type and the frames.
- Browser frames are minified, with no source maps: uploading them needs a Sentry token in the build, a later ticket if the frames are not enough. Errors thrown before the reporter chunk loads (during hydration) are not reported from the browser.
- The Worker grew by about 160 KB gzipped (1.13 to 1.29 MB, of the 3 MB of the free plan). Pages grew by up to 0.5 KB (the root's flag, the router's `onError` and the line of `/privacy`); 39 limits were raised by 1 KB.
- A script that sets the `Origin` header by hand can still post to `/api/errors` and spend the monthly quota; the rate limit (30 a minute per address and location) slows it, and Sentry's own spike protection is the other guard. **Since SAG-358 (2026-12-31):** the route has a limiter of its own, 5 a minute per address and location (a page sends at most five reports a load), the path of a report must be a page as the tracker names it (`server/analytics/pages.ts`), and an isolate sends on at most 20 reports of pages an hour and writes `errors.capped` in the log when it drops the first one. A script that fills that hour hides the errors of pages which that isolate receives until the hour ends; the errors of the server and of the jobs are not counted, and the monthly quota they need is what the cap protects. A rate limit on the DSN key would be the direct guard, but Sentry has it only on the Business and Enterprise plans (<https://docs.sentry.io/pricing/quotas/manage-event-stream-guide/>, read 2026-12-31).
- `@sentry/cloudflare` brings `@sentry/bundler-plugins` and the `sentry` CLI into the production tree of `package-lock.json` (they are not bundled into the Worker). Its optional peer `wrangler` also counts as production in the lockfile from now on, with `miniflare` and its `ws`, so an advisory of that local tooling now fails Dependency review and the daily `npm audit` of production dependencies (the first one, `ws` GHSA-37g9-w4hg-h9qr, was fixed by the wrangler update of the Dependabot PR of SAG-5).

## Alternatives

- **Sentry's browser SDK (`@sentry/react-router`)** (option B): breadcrumbs and source maps, but about 25 to 30 KB on every page, the Sentry origin in the CSP, blocked by many ad blockers, and its own scrubbing to keep in step.
- **Send the message, scrubbed by patterns**: a pattern cannot know every value a statement carries; the log line already decided against it (SAG-134).
- **No dependency, posting envelopes with `fetch`**: smaller, but stack parsing, grouping, flushing in `waitUntil` and the transport would be ours to write and keep.
- **Send server errors even with Global Privacy Control**, since they carry nothing of the person: a broken page for those visitors would still be seen. Not chosen, to keep the rule the plan offered; change it here if errors of those visitors go missing.

## Sources

- Sentry, React Router on Cloudflare: https://docs.sentry.io/platforms/javascript/guides/react-router/manual-setup/cloudflare/ (read 2026-12-10)
- Sentry, Cloudflare: https://docs.sentry.io/platforms/javascript/guides/cloudflare (read 2026-12-10)
- Sentry pricing: https://sentry.io/pricing (read 2026-12-10, through search summaries)
