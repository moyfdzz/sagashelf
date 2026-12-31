# Cloudflare dashboard setup (owner steps)

Some edge settings live in the Cloudflare dashboard and not in this repository. This page lists them in order, with what to check afterwards. The reasons are in [ADR-011](adr/011-edge-security-and-domain.md). Menu names can change; if one differs, look for the same setting by its name.

Never paste a key or a secret into the repository, an issue or a chat. Secrets go in the dashboard under the Worker's variables and secrets, or with `wrangler secret put`.

## 1. Custom domain

The domain is declared in `wrangler.jsonc` (`routes` with `custom_domain: true` for `sagashelf.app` and `www.sagashelf.app`). After the change is merged and deployed, Cloudflare creates the DNS records and certificates by itself.

- [x] **Before merging the domain change:** in the zone `sagashelf.app`, DNS, Records, check that there is no existing record for `sagashelf.app` or `www` (for example a parking page). Cloudflare cannot create a custom domain on a hostname that already has a CNAME record. Remove only records you do not use.
- [x] In the dashboard, open the zone `sagashelf.app` and confirm that the records for `sagashelf.app` and `www` exist and are proxied.
- [x] Open <https://sagashelf.app> and <https://www.sagashelf.app>. The second must redirect to the first.
- [x] Open <https://sagashelf.app/api/health>. It must answer `{"status":"ok"}`.
- [x] After SAG-210 is deployed: `https://sagashelf.<account subdomain>.workers.dev/` no longer answers (no `workers.dev` route), a version preview URL of production answers `301` to `https://sagashelf.app`, and the preview of a pull request still opens. Nothing may point at the old address: the production Clerk webhook and the monitors use `sagashelf.app`. Checked 2026-12-04: the old address answered 404, a version preview 301, a PR preview 200.

## 2. SSL/TLS and DNSSEC

- [x] SSL/TLS, Overview: set the encryption mode to **Full (strict)**. Done by the owner on 2026-10-21.
- [x] SSL/TLS, Edge Certificates: turn **Always Use HTTPS** on. Done and checked on 2026-10-21: `http://sagashelf.app` now answers 301 to HTTPS. Without it a plain `http://` request is answered with the page. Browsers already upgrade `.app` addresses by themselves, but other clients do not.
- [x] DNS, Settings: turn **DNSSEC** on. Checked on 2026-10-21: the DS record is published at `.app` and the chain validates. The domain is registered at Cloudflare, so the signing record is added automatically. Confirm that the status becomes active.

## 3. Bot Fight Mode and AI bots

- [x] Security Settings, filter by "Bot traffic": turn **Bot fight mode** on. Done by the owner on 2026-10-21.
- [x] Security Settings, **Configure AI bot policies**: **Training** is Block, **Agent** is Block, and **Search** is Allow, so the search engines you want to appear in are not blocked. Done by the owner on 2026-10-21 (not visible from outside, because Cloudflare decides verified bots by IP, not by user agent).

## 4. WAF rules (Free plan)

The Free plan allows 5 custom rules and **1 rate-limiting rule** with a 10 second window, the IP as the counting key, and only the path and the verified-bot flag as fields.

- [x] Security, Security rules, Rate limiting rules: the rule `API Burst` matches `(http.request.uri.path wildcard "/api/*") and not cf.client.bot`, 30 requests per 10 seconds per IP, action Block for 10 seconds. Checked on 2026-10-21: of 120 parallel requests to `/api/health`, 31 got `200` and 89 got `429`; the block lifted after 12 seconds; 120 requests to `/` all got `200`. Verified bots are excluded because rate limiting them can hurt search visibility.
- [x] Custom rules: **2 of the 5 are used**, both created on 2026-12-25 (Security, Security rules, Custom rules), both with the action Block. Add another only when abuse appears, and do not block countries or networks without evidence.

### Rule 1: "Block unwanted crawlers by user agent"

The crawlers of SEO tools and two that are not the search bots they resemble. They say who they are, so their name is enough:

```
(lower(http.user_agent) contains "semrushbot") or (lower(http.user_agent) contains "ahrefsbot") or (lower(http.user_agent) contains "serankingbacklinksbot") or (lower(http.user_agent) contains "mj12bot") or (lower(http.user_agent) contains "dotbot") or (lower(http.user_agent) contains "dataforseobot") or (lower(http.user_agent) contains "claude-searchbot") or (lower(http.user_agent) contains "meta-webindexer")
```

Googlebot and Bingbot are not in it, and neither are the fetchers that draw the card of a shared link (`facebookexternalhit`, WhatsApp).

### Rule 2: "Block scanner paths"

The addresses that scanners try and the site does not have, taken from the 404 answers of 30 days (about 36,000: `.env` in dozens of forms, `.git`, `.php`, database dumps, `terraform.tfstate`, `secrets.yaml`, zip files):

```
(not starts_with(http.request.uri.path, "/u/")) and ((http.request.uri.path contains "/.env") or (http.request.uri.path contains "/.git") or starts_with(http.request.uri.path, "/wp-") or (http.request.uri.path contains "/wp-includes/") or (http.request.uri.path contains "/wp-admin/") or (http.request.uri.path contains "/wp-content/") or ends_with(lower(http.request.uri.path), ".php") or ends_with(lower(http.request.uri.path), ".sql") or ends_with(lower(http.request.uri.path), ".gz") or ends_with(lower(http.request.uri.path), ".zip") or ends_with(lower(http.request.uri.path), ".bak") or ends_with(lower(http.request.uri.path), ".tfstate") or ends_with(lower(http.request.uri.path), ".yaml") or ends_with(lower(http.request.uri.path), ".yml") or ends_with(lower(http.request.uri.path), ".log"))
```

**Why it matches no real page.** The address of a title ends in its id and the address of a saga is lower case letters, digits and hyphens (`server/media/slug.ts`, `server/sagas/saga-slug.ts`); no route of `app/routes.ts` and no file of `public/` ends in one of those extensions; `/.well-known/` matches nothing. A profile address may hold a dot, so everything under `/u/` is left out of the rule. **A new route or a new file of `public/` with one of those endings, or one that starts with `/wp-`, needs the rule changed first.**

### Checks of both rules

- [x] From outside, right after creating them (2026-12-25, `curl` against production), 18 of 18 as expected. Blocked with 403: `/privacy` with the user agents of SemrushBot, Claude-SearchBot and meta-webindexer; `/.env`, `/backend/.env.local`, `/.git/config`, `/wp-login.php`, `/backup.sql.gz`, `/secrets.yaml`. Answered 200: `/privacy` with a browser user agent, with `facebookexternalhit` and with WhatsApp's, `/es/privacy`, `/api/health`, `/robots.txt`, `/favicon.svg`, `/import-template.csv`. `/.well-known/security.txt` answers the 404 of the app, not a block.
- [x] A blocked request leaves no line in Workers Observability of `sagashelf` (ask for `/wp-login.php`, then search the path there). Checked on 2026-12-25: the request got the 403 block page, and two searches of the path, 3 and 15 minutes later, showed only lines from before the rules existed.
- [x] After a day, Security, Events: Googlebot and Bingbot are in no blocked event. Read twice in Security, Analytics, Events (sampled logs): on 2026-12-26 (last 24 hours) and on 2026-12-29 (last 72 hours). No event with `bingbot` in the user agent in either reading. With `Googlebot`, the first reading had four blocked requests for `/wp-content/...` from one data center address, a scanner that uses Google's name, stopped by rule 2; the second reading had none. The filter can go in the address: `.../security/analytics/events?user-agent~contains=Googlebot`.

### What to know before changing them

- The Free plan has no regular expressions in a rule: the expressions use `lower()`, `starts_with()`, `ends_with()` and `contains`. Custom rules run before rate limiting, the managed rules and Bot Fight Mode, and a Block stops those later phases (Cloudflare, "Custom rules", <https://developers.cloudflare.com/waf/custom-rules/>, read 2026-12-25).
- `cf.client.bot` is true for every verified bot, the crawlers of SEO tools included, so a rule that leaves "known bots" out leaves them out too.
- **A crawler that calls itself a browser passes rule 1.** What keeps it from waking the database is the copy of the public pages (ADR-091), and `robots.txt` with the `nofollow` links for the ones that obey.
- Rule 2 saves Worker requests and log lines, not database time: a scanner path never reached the database.
- The staging Worker and the previews answer on `workers.dev`, outside the zone: no rule covers them (ADR-011).
- The AI bot policy of section 3 stays as it is. Changing **Search** to Block waits until its screen shows that the category leaves Google and Bing out.

## 5. Turnstile

**The only Turnstile that protects anything is the one inside Clerk's sign-up.** Clerk runs it when it finds a sign-up suspicious, and it is checked in the Clerk dashboard ([incident plan](incident-plan.md)). No form of ours has a widget, and the Worker verifies no token: the unused helper `server/turnstile.ts` was removed in SAG-132.

Left over from before that decision, in Cloudflare and read by no code, and safe to delete by hand:

- The widget `SagaShelf`, in Managed mode for the hostname `sagashelf.app`, if it is the one made for this site. Clerk's is managed apart from it.
- The Worker secret `TURNSTILE_SECRET_KEY`, in the **Production** variables.

A public form that needs a challenge later adds its own widget, secret and verification, in its own ticket, with a test.

## 6. Check the result

- [x] Mozilla Observatory: **A+** on 2026-10-21 (score 145, 12 of 12 tests passed).
- [x] securityheaders.com: **A+** on 2026-10-21. Its only suggestion was `Cross-Origin-Embedder-Policy`, which is deliberately not set because it breaks embedding third-party widgets such as Turnstile and Clerk.
- [x] A burst of requests gets `429`: from the Worker on `/api/locale` and from the WAF rule on `/api/*` (see above and the burst test in `e2e/security.spec.ts`).

## 7. Email (optional)

The contact address uses Cloudflare Email Routing (the zone has its MX, SPF and DKIM records). The dashboard recommends adding a **DMARC** record so mail providers can reject messages that fake an `@sagashelf.app` sender.

- [x] DMARC Management is enabled. Checked on 2026-10-21: `_dmarc` is `v=DMARC1; p=none; rua=mailto:...@dmarc-reports.cloudflare.net` (monitoring mode, reports go to Cloudflare), next to the existing SPF and DKIM records. Move to a stricter policy only after the reports show that all legitimate mail passes.

## 8. Clerk accounts (SAG-10)

The reasons are in [ADR-003](adr/003-auth-clerk.md). Clerk has two instances: **Development** (used locally and on previews) and **Production** (created when the site goes live). Never paste a key into the repository, an issue or a chat.

### Development instance (done for local work)

- [x] Application `SagaShelf` in the Clerk organization on the Hobby plan.
- [x] Email is required at sign-up with a verification code. Username is required (3 to 30 characters, no extended characters, no numeric-only names). Password is on, with **Reject compromised passwords**. Google is on in SSO connections.
- [x] Protections: **Block email subaddresses**, **Block sign-ups that use disposable email addresses** and **Challenge suspicious sign-ups** are enabled. The bot challenge is under Configure, Protect, Protections.
- [x] **Enable API keys** (the dialog that lets users generate keys for your own API) is **not** needed and stays off.
- [x] Keys: the publishable key and the secret key come from the **API keys** page. The secret key is shown in full only when it is created, so copy it at that moment. The dashboard of this instance showed **JWKS Public Key** (a JSON file at `/.well-known/jwks.json`) and no PEM button, so the PEM was derived from the JWK (an RSA public key, `jwk` to `spki` in Node's `crypto`).
- [x] Local values go in `.dev.vars` (names in `.env.example`): `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `CLERK_JWT_KEY`. The PEM goes on one line with `\n` between its lines, and the code turns those back into line breaks.

### Worker variables and secrets

| Name                    | Kind                  | Where                                                           |
| ----------------------- | --------------------- | --------------------------------------------------------------- |
| `CLERK_SECRET_KEY`      | Secret                | Previews Base (development key) and Production (production key) |
| `CLERK_PUBLISHABLE_KEY` | Public variable       | `wrangler.jsonc` (`previews.vars` and `vars` for production)    |
| `CLERK_JWT_KEY`         | Public variable (PEM) | `wrangler.jsonc` (`previews.vars` and `vars` for production)    |

- [x] The secret key is in **Previews Base** (set by the owner on 2026-10-21). The two public values live in `wrangler.jsonc`, not in the dashboard: a variable added by hand in the dashboard makes Cloudflare report that the dashboard and the file are out of sync, and, without `keep_vars` (section 11), a deployment overwrites it. The JWT public key is written there as a normal JSON string with `\n` line breaks. A copy pasted into the dashboard keeps its quotes, and the code removes them anyway.
- [x] gitleaks flags a publishable key as a generic API key, although it is public by design. `.gitleaks.toml` keeps the default rules and allows only the exact value of the development publishable key. When the production instance exists, add its `pk_live_` value to that list in the same way; never allow a whole rule or file. The action runs gitleaks 8.24.3, which reads the singular `[allowlist]` table (`[[allowlists]]` needs 8.25 and is ignored silently by 8.24.3, which is why the first attempt still failed). Checked on 2026-10-22 with the gitleaks Docker images 8.24.3 and latest, on the same commit range as the CI: the finding appears with the default rules and disappears with the exception, and a different `pk_test_` value is still reported.
- [ ] Delete the dashboard copies of `CLERK_PUBLISHABLE_KEY` and `CLERK_JWT_KEY` in Previews Base once the file is deployed, so there is one source of truth. Leave the secret key.
- [ ] Without these values a deployment still serves the public pages, and protected routes and the sign-in pages answer 503.

### Signing keys: from RSA-2048 to RSA-3072 (SAG-350)

Clerk offers to move an instance to a 3072-bit signing key (its email of 2026-12-22: no deadline, the present key keeps working). How a rotation goes and why the order matters is in [`secrets.md`](secrets.md), "Clerk's signing keys".

- [x] 2026-12-31: the new public key of each instance is in `CLERK_JWT_KEY` next to the present one (`vars`, `previews.vars`, `env.staging.vars`). Both were taken from the public key list of each instance, where the new one already was, and compared with it after writing.
- [ ] Before the switch of the development instance, the two other places that hold its key: the `CLERK_JWT_KEY` of your `.dev.vars` (it wins over `wrangler.jsonc` on the local dev server: write the same two keys there, or the local server refuses every session after the switch), and the open pull requests (a preview built from a branch cut before this change holds the old key only: update the branch from `main`, or expect its preview to refuse sessions).
- [ ] Development instance: Clerk, API keys, Signing keys, **Switch to RSA-3072**. Then sign in on staging and open `/library`. Write the date here: the old key is revoked 30 days later.
- [ ] Production instance: the same, after staging answered. Write the date here.
- [ ] The old key of an instance leaves `wrangler.jsonc` (and `.dev.vars`) only **after that instance has switched** and before its own revocation, 30 days later: one pull request for each instance, or one for both once both have switched. Removing the old key of an instance that has not switched refuses every session, since Clerk still signs with it.
- **Do not press the switch of an instance before the deployment that carries its new key is live**: every signed-in request would be refused until one is.

### Production instance (when the site goes live)

- [x] In Clerk, create the Production instance from the Development one and choose the domain `sagashelf.app`. Done on 2026-10-23, and the domain shows as Verified.
- [x] In Cloudflare, DNS, added the CNAME records Clerk lists, all set to **DNS only** (grey cloud). Done on 2026-10-23.
- [x] Our own Google OAuth credentials were created in Google Cloud (a consent screen and an OAuth client of type web), with the redirect URI Clerk shows, and pasted into Clerk's Google connection with the default scopes only. The app was published on 2026-10-23, after SAG-34 added `/privacy` and `/terms`: Google keeps the Publish app button disabled without a privacy policy URL. No logo was uploaded, because Google asks for verification once there is one.
- [x] The production publishable key and JWT public key are in `vars` of `wrangler.jsonc`, and the secret key is a Workers secret in Production (`wrangler secret put`, 2026-10-23). Before this, `/sign-in` answered 503 on `sagashelf.app`, which is the designed answer without keys.
- [x] The Clerk instance, its webhook endpoint (section 9) and its Svix signing secret are separate for each instance.
- [x] Checked in a browser by the owner on 2026-10-23: sign-up and sign-in with Google with an account outside the test users after publishing, and the new user appeared in the production database. The grades of securityheaders.com and the Observatory were not run again after this change.
- [x] **Decision (2026-10-31): the administrator signs in with Google, with 2-step verification on the Google account** (the owner turned it on that day). The admin guard needs a verified Google login, and Cloudflare Access can still be put in front of `/admin` later without changing the code.
- [ ] Set the first administrator by hand in the database after their mirror row exists (SAG-11): the account must be the one with the Google login and 2-step verification. **Open:** it has not been done, and no administrator exists in production. It is done after the deploy of SAG-92 (see "Saga curation screen" below), because that is the first route that asks for the role.

## 9. Clerk webhook (SAG-11)

The endpoint is `POST /webhooks/clerk`. How it works is in [ADR-003](adr/003-auth-clerk.md#the-webhook). Each Clerk instance has its own endpoint and its own signing secret.

### Before the first deploy that uses it

- [x] Migration `0004_users_clerk_updated_at` was applied to the production database by the owner on 2026-10-23 (the preview database was not checked here).

### Create the endpoint (development instance first)

- [ ] In Clerk, Configure, Webhooks, Add endpoint. The URL must be public. For a pull request preview use its URL, `https://<preview>.workers.dev/webhooks/clerk`; for production, `https://sagashelf.app/webhooks/clerk`. A local server is not reachable by Clerk.
- [ ] Subscribe to **only** `user.created`, `user.updated` and `user.deleted`. Other events are answered 200 and ignored, but there is no reason to send them.
- [ ] Copy the **Signing Secret** (starts with `whsec_`) from the endpoint page. Store it only as the Worker secret `CLERK_WEBHOOK_SIGNING_SECRET`: in **Previews Base** for the development instance, and in **Production** for the production instance. Never in the repository, an issue or a chat. In `.dev.vars` only for your own tests.
- [ ] Without the secret the endpoint answers 503, so a deployment that has not been set up never accepts an event.
- [ ] With the endpoint created, use Clerk's **Testing** tab to send an example event, and check the **delivery log**: the answer must be 200 with a body like `{"status":"applied"}` (or `"ignored"` for an event we do not use).
- [ ] **Bot Fight Mode** (section 3) may challenge Svix's requests, because on the Free plan it cannot be skipped with a WAF rule. If the delivery log shows 403 or a Cloudflare challenge page, tell the owner before changing anything: the options are a narrow WAF rule, or turning that setting off for this path where the plan allows it. Not checked yet.

### Production endpoint (done on 2026-10-23)

- [x] Endpoint `https://sagashelf.app/webhooks/clerk` in the **Production** Clerk instance, subscribed to `user.created`, `user.updated` and `user.deleted` only. Its signing secret is the Workers secret `CLERK_WEBHOOK_SIGNING_SECRET` in Production.
- [x] An unsigned request to the endpoint answered `401` (not `503`) once the secret was set.
- [x] A real sign-up with Google created the row in `users` of the production database: Clerk delivered `user.created`, the signature was verified and the account was mirrored. Clerk's Testing tab sends an example user with no email, which the endpoint refuses on purpose (`rejected`, status 200).
- [x] **Bot Fight Mode** did not stop Svix's delivery of a real event (the row exists), so no WAF exception was needed. This was seen once; check the delivery log again if deliveries start to fail.

### Test it locally, without real data

- **Automatic tests:** `npm run test` covers the route and the planning rules with fake events and a signing secret made for the tests. `npm run test:integration` (needs `npm run db:up`) runs the replay, ordering, deletion and refusal cases on a real Postgres.
- **A signed request against `npm run dev`:** put `CLERK_WEBHOOK_SIGNING_SECRET=whsec_` followed by any base64 text in `.dev.vars`, restart the dev server, and send an event signed with that same secret (the Standard Webhooks scheme: HMAC-SHA256, in base64, over `svix-id.svix-timestamp.body`, in the `svix-signature` header as `v1,<signature>`). Use the fake users of the tests, never a real person's data. An event of a type we do not use answers 200 `ignored` without a database; a user event needs `DATABASE_URL` to a database that the Neon HTTP driver can reach, so use a Neon preview branch, not the local Docker one.
- **Verified in the Worker runtime on 2026-10-22:** with a signing secret made for the check, a valid event answered 200, and a missing signature, a wrong secret, a changed body and a 10 minute old timestamp all answered 401.
- **Verified on a preview on 2026-10-22:** Clerk's Testing tab sent an example `user.created` to the preview of the `feat/SAG-12-account-settings` branch, and the delivery log showed `200` with `{"status":"rejected"}`. That is the expected answer: the example has no username and no email, so it is refused. It proves the signature check, the database connection of the preview and the write to `processed_webhooks` and the outbox. The `applied` path needs a real sign-up (the examples never have a username and a verified email).

### Things learned while setting up the preview endpoint (2026-10-22)

- **A secret added to Previews Base after a preview exists did not reach that preview.** The preview answered `503 not_configured` for several builds, even with a code change that forced a new version. Adding the same secret in the settings of the preview itself fixed it at once (`401` for an unsigned request, with no new build). The likely reason is that a preview takes a copy of Previews Base when it is created, but this was not found in Cloudflare's documentation. So: put a new secret in Previews Base **and**, for a branch that already has a preview, in that preview's own settings (or delete the branch's preview and push again).
- **Empty commits and comment-only changes do not make a new version.** A comment does not change the bundle, so it cannot be used to force a rebuild.
- **The preview URL of a branch is `https://<branch with dashes>-sagashelf.<account subdomain>.workers.dev`** and only exists while the branch does (it answers 404 after the branch is deleted). The endpoint URL in Clerk must be edited whenever the branch changes. Old per-version preview URLs of earlier pull requests answered Cloudflare error 1101, and the cause is unknown; a new preview worked.
- **Clerk's example events give the event time in seconds** (the user's own times are in milliseconds). The webhook reads both.
- The endpoint logs a warning that names `CLERK_WEBHOOK_SIGNING_SECRET` when the secret is missing, so a `503` can be traced in Observability.

## 10. TMDB (SAG-13)

- [x] Account on themoviedb.org (owner, 2026-10-25). The adapter uses the **API Read Access Token** (the long one that starts with `eyJ`), not the short v3 API key: it goes in an `Authorization` header, so it never appears in a URL, an error or a log.
- [ ] Local value in `.dev.vars`: `TMDB_READ_ACCESS_TOKEN` (name in `.env.example`).
- [ ] Workers secret `TMDB_READ_ACCESS_TOKEN`, with `wrangler secret put TMDB_READ_ACCESS_TOKEN` for Production, and in Previews Base. For a branch that already has a preview, also in that preview's own settings (see section 9). Without it no provider exists and the search answers from the database.
- [ ] The TMDB logo and notice on the credits page (SAG-31). Terms read 2026-10-25; non-commercial use only; data kept at most 6 months (ADR-016).

## 11. Open Library (SAG-14)

Books come from Open Library, which needs no key ([ADR-021](adr/021-books-open-library.md)). The adapter is switched on by a plain variable, `OPEN_LIBRARY_ENABLED`, so CI and previews never call the real service.

- [ ] Local value in `.dev.vars`: `OPEN_LIBRARY_ENABLED=true` (name in `.env.example`).
- [ ] **Production** variable `OPEN_LIBRARY_ENABLED` = `true`, as plain text (it is not a secret), in the Worker's Settings, Variables and Secrets. Do it **after** the migration `0009` is applied and the code is deployed: before that the code does not know the variable. It is not in `wrangler.jsonc` on purpose: the end-to-end tests in CI run on the production build, which would read it from there. A variable added by hand in the dashboard makes Cloudflare say that the dashboard and the file differ (section 8); that is expected for this one.
- [ ] **A deployment deleted it once (2026-10-29).** Wrangler treats the file as the only source of truth and deletes the variables of the dashboard that the file does not list (the text of `keep_vars` in `node_modules/wrangler/config-schema.json` says so). After the merges of SAG-69 and SAG-65 the Production table had lost `OPEN_LIBRARY_ENABLED` and `MANGADEX_ENABLED`, and the search lost the Books and Manga tabs. The fix is `"keep_vars": true` in `wrangler.jsonc` (SAG-74): a deployment now keeps the variables that are only in the dashboard, and still sets the ones the file lists. The effect cannot be tried locally; it is confirmed by the deployment that follows the merge of SAG-74. Two consequences: deleting a variable from the file no longer deletes it in the dashboard (delete it there too), and if the tabs disappear again after a deployment, the variables are the first thing to look at.
- [ ] Previews Base: leave it unset, unless a preview is made to try books (then also in that preview's own settings, section 9).
- [ ] Check after the deploy: `/search?q=dune&type=book` shows books with covers, a book opens, and the covers load from `/img/open_library/...` (no request goes to `covers.openlibrary.org` from the browser).
- [ ] Migration `0009_media_items_creators` (a nullable column) applied in production by the owner **before** the merge, with the steps of the handoff (direct Neon connection, `npm.cmd run db:migrate`, then remove `DATABASE_URL`). Check with `SELECT column_name FROM information_schema.columns WHERE table_name = 'media_items' AND column_name = 'creators'`.

## 12. MangaDex (SAG-66)

Manga comes from MangaDex, which needs no key ([ADR-022](adr/022-manga-mangadex.md)). Like Open Library, it is switched on by a plain variable, `MANGADEX_ENABLED`, so CI and previews never call the real service.

- [ ] Local value in `.dev.vars`: `MANGADEX_ENABLED=true` (name in `.env.example`).
- [ ] **Production** variable `MANGADEX_ENABLED` = `true`, as plain text, in the Worker's Settings, Variables and Secrets, **after** the code is deployed (before that the code does not know the variable). Not in `wrangler.jsonc` for the same reason as section 11, and kept across deployments by `keep_vars` (see the note there). No migration is needed.
- [ ] Previews Base: leave it unset.
- [ ] Check after the deploy: `/search?q=one+piece&type=manga` shows manga with covers and authors (the covers appear a few at a time, 4 a second), a manga opens with its synopsis and the link "Ver en MangaDex", and the covers load from `/img/mangadex/...`.
- [ ] Watch for a few days: the search `failed` list or the log for `mangadex` with `429` or `403`. The Worker shares its outgoing address with others, so MangaDex may limit it; the circuit then opens for a minute and the rest of the search keeps working (ADR-022). If it happens often, tell the owner before changing anything.
- [ ] Removal requests: nothing to do until one arrives. The procedure is in ADR-022 (a list in `server/providers/removed.ts`, a deploy, and deleting the saved row after the owner decides).

## 13. Wikidata (SAG-16)

The other formats of a story come from Wikidata, which needs no key ([ADR-025](adr/025-wikidata.md)). Like Open Library and MangaDex, it is switched on by a plain variable, `WIKIDATA_ENABLED`, so CI and previews never call the real service.

- [ ] **Migration `0013_wikidata`** (three new tables and the column `media_items.cross_ids`, all additive) applied in production by the owner **with the PR open and before the merge**, with the steps of the handoff. Check with `SELECT table_name FROM information_schema.tables WHERE table_name LIKE '%wikidata%'` (three rows) and `SELECT column_name FROM information_schema.columns WHERE table_name = 'media_items' AND column_name = 'cross_ids'`.
- [ ] Local value in `.dev.vars`: `WIKIDATA_ENABLED=true` (name in `.env.example`). Do not turn it on against the remote database of `.dev.vars` unless the owner wants the cron job run by hand, because the job writes.
- [ ] **Production** variable `WIKIDATA_ENABLED` = `true`, as plain text, in the Worker's Settings, Variables and Secrets, **after** the code is deployed. Not in `wrangler.jsonc`, and kept across deployments by `keep_vars`.
- [ ] Previews Base: leave it unset.
- [ ] Check after the first cron runs (every 6 hours): the Worker logs show `wikidata.batch` with `found`, `matched` and `unknown`, and no `job.failed` for `enrich-wikidata`. Then `SELECT count(*) FILTER (WHERE qid IS NOT NULL) AS matched, count(*) AS total FROM media_wikidata;` says how much of the catalog Wikidata knows. A title of a well-known anime shows "Otros formatos de esta historia".
- [ ] Watch for a few days: a `429` or `403` from `wikidata` opens the circuit for five minutes. If `job.failed` appears for CPU time, tell the owner before changing anything (ADR-007: the Workers paid plan is the answer).

### Sagas (SAG-25)

The sagas need nothing new in the dashboard: they use `WIKIDATA_ENABLED` and the cron of section 13. The migration is `0014_sagas` (additive: a table, two columns of `sagas` and two of `wikidata_items`), applied by the owner with the PR open and before the merge, like `0013`.

- [ ] Check after the migration: `SELECT table_name FROM information_schema.tables WHERE table_name = 'saga_wikidata_members'` (one row) and `SELECT column_name FROM information_schema.columns WHERE table_name = 'wikidata_items' AND column_name IN ('year', 'details_at')` (two rows).
- [ ] Check after the first cron run that follows the deploy: the Worker logs show `sagas.sync` with `sagas: 21` and an `items` count near 160, and no `job.failed` for `sync-sagas`. Then `SELECT count(*) FROM sagas` is 21, and `https://sagashelf.app/sagas/attack-on-titan` opens.
- [ ] Watch the first runs: the scheduled invocation shares 50 subrequests (ADR-026 counts at most 49). If `job.failed` appears for the subrequest limit or the CPU time, tell the owner before changing anything.

### Saga curation screen (SAG-92)

`/admin/sagas` is for the administrator only: a Google login that Clerk says is verified **and** the role `admin` in our `users` table. The migration is `0015_saga_curation` (additive: three columns of `sagas`, with checks, and a unique constraint on `franchise_qid`). It is applied by the owner with the PR open and **before** the merge, because the new code reads `sagas.status` on every page of a saga.

- [ ] Check after the migration: `SELECT column_name FROM information_schema.columns WHERE table_name = 'sagas' AND column_name IN ('status', 'origin', 'franchise_qid')` (three rows) and `SELECT status, origin, count(*) FROM sagas GROUP BY 1, 2` (every saga `published` and `file`).
- [ ] After the deploy, give the role to the owner's row: first `SELECT id, username, role FROM users` (no emails), then `UPDATE users SET role = 'admin' WHERE id = '<the id of the owner>'`, and check that one row changed.
- [ ] Open `https://sagashelf.app/admin/sagas` signed in with Google: the list of sagas shows. **This is the first time the guard asks Clerk for the Google login of a real account** (ADR-003, "not tested"): if the page answers 403, the role or the verified Google login is missing, and a 503 says Clerk's keys are missing.
- [ ] Try it: create a draft, add a work (for example `Q22126305`), move it, publish it, open its public page, unpublish it, and check that the public page answers 404 again. Every change is a row of `audit_log` (`SELECT action, metadata FROM audit_log ORDER BY created_at DESC LIMIT 10`).
- [ ] Watch the first runs of the cron: `sagas.drafts` in the Worker logs says drafts were proposed, and `job.failed` with `propose-saga-drafts` is the one to tell the owner about. The drafts wait for a run in which the sync had nothing to do.

## 14. TVmaze (SAG-90)

The next episode of a series comes from TVmaze, which needs no key ([ADR-027](adr/027-tvmaze-next-episode.md)). Like the other services, it is switched on by a plain variable, `TVMAZE_ENABLED`, so CI and previews never call the real service. It also adds a **second Cron Trigger** to `wrangler.jsonc`, which the deployment sets by itself: check afterwards that the Worker shows it. The strings of the triggers changed with SAG-331 ([ADR-090](adr/090-cron-window.md)): today they are `10 */6 * * *`, `15 * * * *` and `20 */6 * * *`.

- [ ] **Migration `0016_tvmaze_next_episode`** (a table and two columns of `media_wikidata`, all additive) applied in production by the owner **with the PR open and before the merge**: the Wikidata job of the code that is deployed writes the new columns. Check with `SELECT table_name FROM information_schema.tables WHERE table_name = 'media_next_episode'` (one row) and `SELECT column_name FROM information_schema.columns WHERE table_name = 'media_wikidata' AND column_name IN ('tvmaze_id', 'tvmaze_checked_at')` (two rows).
- [ ] Local value in `.dev.vars`: `TVMAZE_ENABLED=true` (name in `.env.example`).
- [ ] **Production** variable `TVMAZE_ENABLED` = `true`, as plain text, in the Worker's Settings, Variables and Secrets, **after** the code is deployed. Not in `wrangler.jsonc`, and kept across deployments by `keep_vars`.
- [ ] Previews Base: leave it unset.
- [ ] In the Worker's Settings, Triggers: the Cron Triggers of `wrangler.jsonc` (two when this step was written; three since SAG-331: `10 */6 * * *`, `15 * * * *` and `20 */6 * * *`).
- [ ] Check after the first runs: the ids first (the Wikidata job brings them, 20 titles a run): `SELECT count(*) FILTER (WHERE tvmaze_id IS NOT NULL) AS with_id, count(*) AS series FROM media_wikidata mw JOIN media_items m ON m.id = mw.media_id WHERE m.type IN ('series', 'anime')`. Then, a run of the second trigger later, the Worker logs show `tvmaze.batch` with `found`, `saved`, `withNext` and `failed`, and no `job.failed` for `refresh-next-episodes`; and `SELECT count(*) FILTER (WHERE air_date >= current_date) AS with_next, count(*) AS asked FROM media_next_episode`. A series that is running shows "Próximo episodio" on its page.
- [ ] Watch for a few days: `stopped: true` in `tvmaze.batch` means TVmaze said 429 (the rule is per address and a Worker shares its address). If it happens often, tell the owner before changing anything.

## 15. Discord webhooks (SAG-27)

People connect the webhook of a Discord channel in `/settings/notifications` ([ADR-029](adr/029-discord-webhooks.md)). The address is entered by each person and kept in their row, so there is **no secret of Cloudflare to set**. The feature is switched on by a plain variable, `WEBHOOKS_ENABLED`, so CI and previews never send anything. It adds a **third Cron Trigger**, `15 * * * *`, with an invocation of its own.

- [ ] **Before the migration**, in the Neon SQL Editor (production branch): `SELECT count(*) FROM webhook_endpoints;` must be `0`. Nothing writes to that table before SAG-27, so the new checks cannot fail on old data.
- [ ] **Migration `0017_webhook_delivery`** (a column, an index, a unique constraint and two checks, all additive) applied in production by the owner **with the PR open and before the merge**: the deployed code reads `outbox.endpoint_id` and `webhook_endpoints.disabled_reason`. Check afterwards: `SELECT column_name FROM information_schema.columns WHERE table_name = 'outbox' AND column_name = 'endpoint_id' UNION ALL SELECT column_name FROM information_schema.columns WHERE table_name = 'webhook_endpoints' AND column_name = 'disabled_reason';` must give two rows.
- [ ] Local value in `.dev.vars`: `WEBHOOKS_ENABLED=true` (name in `.env.example`). Never run a test against the real Discord from the local app with the remote database of `.dev.vars`.
- [ ] **Production** variable `WEBHOOKS_ENABLED` = `true`, as plain text, in the Worker's Settings, Variables and Secrets, **after** the code is deployed. Not in `wrangler.jsonc`, and kept across deployments by `keep_vars`.
- [ ] Previews Base: leave it unset.
- [ ] In the Worker's Settings, Triggers: **three** Cron Triggers, `10 */6 * * *`, `15 * * * *` and `20 */6 * * *` (the strings since SAG-331).
- [ ] Make a Discord server of your own with a channel for yourself (the advice the page gives), create a webhook in it (the channel's settings, Integrations, Webhooks, New webhook, Copy URL), paste it in `/settings/notifications` and press "Send a test message". It must arrive in the channel and show as "Delivered" in the latest deliveries. **Never paste the address in a chat or a ticket.**
- [ ] Try the dead webhook: delete the webhook in Discord and press the test button again. The page must say the webhook no longer exists and show it as off, with a button to turn it back on.
- [ ] Look in the logs for `webhooks.batch` (once an hour, with counts) and for `job.failed`. Nothing is queued by the app except the test, so `found: 0` is the normal answer for now.

## 16. Cookieless analytics (SAG-24)

Our own analytics replace Cloudflare Web Analytics ([ADR-009](adr/009-analytics-cookieless.md), [ADR-050](adr/050-analytics-collector.md)). The tracker is switched on by a plain variable, `ANALYTICS_ENABLED`, so CI and previews never measure. The privacy policy describes what is measured and no longer mentions Cloudflare Web Analytics, so the order of the switch-over matters: **turn the old service off first**, then deploy the policy, then turn ours on. That way the policy never says less than what is measured (the old policy still talks about Web Analytics, which is harmless while it is on, and between the deploy and the variable nothing is measured at all).

- [x] Migrations `0033` (events and salts) and `0034` (daily rollups) applied in production by the owner on 2026-11-12; the three tables `analytics_daily`, `analytics_events` and `analytics_salts` exist.
- [x] **First, before merging the pull request of the policy,** in the Cloudflare dashboard turn **Cloudflare Web Analytics off** for the site. The policy that is deployed today still names it; once the new text is deployed it must not be collecting anything the text does not say. If you cannot find where, say what you see on the screen.
- [x] Then merge the pull request with the new text of `/privacy` and wait for the deploy (the page says "Estadísticas de uso"). From here until the next step nothing is measured.
- [x] **Last:** the **Production** variable `ANALYTICS_ENABLED` = `true`, as plain text (it is not a secret), in the Worker's Settings, Variables and Secrets. Not in `wrangler.jsonc`, and kept across deployments by `keep_vars`. Local value in `.dev.vars` if you want to try it in development (name in `.env.example`); previews: leave it unset.
- [x] Check it measures: in an ordinary window, with no Do Not Track and signed out, open the home page, `/search` with a search and one more page. In the Neon SQL Editor (production branch): `SELECT kind, path, country, device FROM analytics_events ORDER BY occurred_at DESC LIMIT 10;` must show `pageview` rows with the kind of page (`/`, `/search`, `/sagas/:slug`, never a name), a `search` row with only its type and `engaged` rows. Paste only that result: the table has no emails, addresses or names.
- [x] Check it does not measure an administrator: signed in as an administrator, browse a few pages. No new rows (checked on 2026-11-12: `count(*)` of `analytics_events` stayed at 15).
- [ ] Check it does not measure you with Do Not Track or Global Privacy Control on in the browser: no new rows either. Not tried yet.
- [x] After the first midnight UTC (that is 18:00 in Mexico City) the Cron Trigger of the clean-ups rolls the day up at its next run, 00:20 UTC (18:20 in Mexico City; 00:30 until SAG-331): `SELECT day, dimension, value, events, visitors FROM analytics_daily WHERE dimension = 'kind' ORDER BY day DESC LIMIT 10;` must show the day that just ended in UTC. In the logs, `analytics.rolled_up`; `job.failed` with `roll-up-analytics` means it did not run.
- [ ] Watch the compute hours of Neon for a few weeks (Neon console, Usage). Every counted event is a write: if the database stops sleeping, a buffer is a ticket of its own (ADR-050).
- [ ] **Decided on 2026-11-12:** the privacy policy keeps the contact email as the only way to reach the person responsible. Article 15 of the Mexican personal data law asks an aviso de privacidad for the identity and the address of who handles the data and the way to use the ARCO rights; whether the email is enough was not settled (the full text of the law was only read to article 50), so it is still a question for a legal review.

### The speed of the pages (SAG-254)

Core Web Vitals go in the same system and under the same switch ([ADR-050](adr/050-analytics-collector.md), amendment of SAG-254). The privacy policy says the speed is measured and is deployed with the code, so nothing else is turned on.

- [x] **Migration `0035_web_vitals` applied in production by the owner BEFORE the merge, with the pull request open.** The code writes three new columns in every event, so a deploy before the migration would fail every event. It is additive (three empty columns, a table, a wider check), and the code that runs today works with it. Check in the Neon SQL Editor: `SELECT column_name FROM information_schema.columns WHERE table_name = 'analytics_events' AND column_name IN ('lcp_ms', 'cls', 'inp_ms') ORDER BY 1;` must give three rows, and `SELECT count(*) FROM analytics_vitals_daily;` must give `0`.
- [x] After the merge and the deploy, in Chrome (not Brave: it sends Global Privacy Control), signed out: open `/search`, wait 3 seconds, click a link of the header and then close the tab or open another page. `SELECT kind, path, lcp_ms, cls, inp_ms FROM analytics_events WHERE kind = 'vitals' ORDER BY occurred_at DESC LIMIT 5;` must show **one** row for that visit with `path` `/search` (the page where it started, not the one you moved to), `lcp_ms` and `cls`, and `inp_ms` because you clicked.
- [x] The day after, after 00:30 UTC: `SELECT day, page, metric, samples, p75, good, needs_improvement, poor FROM analytics_vitals_daily ORDER BY day DESC, page, metric LIMIT 12;` must show the day with the metrics that were measured.

## 17. Monitoring (SAG-260)

Nobody is told today when the site fails or when a free plan limit is near. Items 1 to 3 of the ticket are here, and error capture with Sentry (items 4 and 5, [ADR-087](adr/087-error-capture-with-sentry.md)) at the end. Everything on this page is done by the owner in each dashboard, one step at a time. Write the date and the number you saw next to each box, and the source of any limit you did not read in this repository.

### The two health routes

- `/api/health` answers `{"status":"ok"}` and **never opens the database**. It is for the uptime monitor that runs every 5 minutes, and it is what the end-to-end tests wait for (CI has no database).
- `/api/health/database` runs `select 1`. It answers `{"status":"ok"}`, or `503 {"status":"unavailable"}` with no detail when the database does not answer within 8 seconds or cannot be opened. The reason goes to the Worker log as an `request.failed` line (the name of the error, never its message).
- **Why two:** every call to the second one wakes the Neon compute, which pauses after 5 minutes without a query and has 100 compute hours a month on the Free plan ([ADR-002](adr/002-data-postgres-neon-drizzle.md), read 2026-10-21). A monitor that called it every 5 minutes would keep the database awake all month (about 180 hours at 0.25 CU). One call keeps the database awake about 5 minutes, which is about 0.02 CU-hours at 0.25 CU (a calculation, not a measure; it adds less when something else woke the database a moment before). **Decided on 2026-11-19:** two monitors in UptimeRobot. One calls `/api/health` every 5 minutes. The other calls the database route **once a day** (24 hours), about 0.6 CU-hours a month. A summary of the pricing page said the free interval was fixed at 5 minutes, and that was wrong: the slider of the monitor on the free plan offers 5 minutes, 30 minutes, 1 hour, 12 hours and 24 hours without the paid mark (seen by the owner on 2026-11-19). The route is public, so anybody can call it and wake the compute; the rate rule `API Burst` of section 4 (30 requests per 10 seconds per IP, verified bots excluded) only limits how fast. That exposure already exists on every public page that reads data (`/search`, `/sagas`), so it is accepted here; watch the Neon usage (SAG-260 item 1).

### What to set up

- [x] **Neon usage read on 2026-11-18** (Billing, Usage, since 1 November): 40.1 CU-hours of 100, 0.18 GB of storage. At about 2.3 CU-hours a day the month ends near 70. Look at it again once a month.
- [x] **Monitor 1 (the Worker), created on 2026-11-19:** UptimeRobot (free plan, intervals of 5 minutes to 24 hours on the slider, email alerts; the sources read on 2026-11-19 disagree on the exact limits, so the screen of the monitor is the reference). An HTTP monitor on `https://sagashelf.app/api/health`, every 5 minutes, alert by email. Its terms for non-commercial use were not settled in the sources read; this project is a personal, non-commercial portfolio.
- [x] **Monitor 2 (the database), created on 2026-11-19:** an HTTP monitor on `https://sagashelf.app/api/health/database` with the interval at **24h**. It wakes the Neon compute once a day, about 0.02 CU-hours. Never put this URL on the 5 minute monitor.
- [x] Test the alert (the email arrived on 2026-11-19): create a temporary monitor for `https://sagashelf.app/api/health/nowhere` (a `404`), wait for the email, and delete it.
- [x] **Neon alerts: there are none on the Free plan** (answer of the assistant of the Neon console, 2026-11-19, not checked in the Neon documentation). Email alerts are for spending, on the paid plans only. On the Free plan, when the 100 CU-hours run out the compute is suspended until the next billing period (before this, ADR-002 said this was not stated). Quotas set through the API would suspend the database on purpose, so they are not used. A check by the API would need a full-access Neon key stored in GitHub, so it is not done either.
- [x] **Look at Neon usage by hand on the 15th and the 25th of each month** (Billing, Usage), with a reminder in the owner's calendar. On the 25th, above about 80 CU-hours: lower the activity of the database (for example `WEBHOOKS_ENABLED=false`) or decide on the plan. The daily database monitor would show Down if the compute were ever suspended. **Done on 2026-12-18:** two monthly events in the owner's calendar, on the 15th and the 25th at 10:00 Mexico City time, the first on 2026-12-25. The same events remind of the Clerk number below.
- [x] **Cloudflare Notifications:** Notifications, add one for Workers usage and one for errors if the Free plan offers them. Write what the screen offered, the thresholds and the date. **Done on 2026-12-17.** What the account offered that day: no notification for Workers errors or health (Health Checks are for paid zone plans); under "Usage based billing", a threshold per product. The page is not in the menu of the new dashboard: open `https://dash.cloudflare.com/?to=/:account/notifications`.
  - **R2 Storage above 5 GB**, by email (the threshold is typed in bytes: 5,000,000,000). R2 is billed by use on the saved card with no spending limit ([ADR-036](adr/036-daily-encrypted-database-copy.md)), and its free storage is 10 GB.
  - **No threshold for Workers requests was made**, though the screen offers one: the spending limit of US$1 of [ADR-088](adr/088-workers-paid.md) already blocks usage charges of Workers. If that limit is raised or removed, add a threshold here. Cloudflare had also made a "Default budget alert" by itself, a spending alert by email.
  - Alerts on the logs come from **Observability, Monitors (Beta)**, not from Notifications. Two monitors on Workers Logs, each firing at 1 or more in 1 minute, repeating at most every hour, by email:
    - **"SagaShelf: Worker exceededCpu"**: `$workers.outcome` = `exceededCpu`. **Not proven:** no run has gone over the CPU limit since the monitor was made (the last ones were before Workers Paid, [ADR-088](adr/088-workers-paid.md)), so it has never been seen firing.
    - **"SagaShelf: scheduled job.failed"**: `event` = `job.failed`. Workers Logs keeps each field of a JSON log line in its own column, so the filter is on `event`; a filter on `message` found nothing. The filter was proven with `event` = `webhooks.batch`, which matched once an hour.
    - Both read **every Worker of the account**, so a `job.failed` on staging also sends the email.
- [x] **Clerk:** once a month look at the dashboard for monthly active users against the Free plan limit (read the limit in the Clerk pricing page and write it here with the date). **Read on 2026-12-17** (clerk.com/pricing): the free plan is called **Hobby** and allows **50,000 monthly retained users per app** (a person who comes back a day or more after signing up); over the limit there is a month of grace before Pro is needed. **Users** in the dashboard showed 3 that day, and the retained users can never be more than that.
- [x] Check that a stopped database makes the database route fail: in a copy of the Neon branch you do not use (never production), or by reading the unit test, which makes the statement fail and the open fail and expects `503`. Do not stop the production database to test this. **Done on 2026-12-17 by reading** `app/routes/api.health.database.test.ts`: a failing statement, a database that cannot be opened and one that does not answer in time each answer `503` with no detail.

### Error capture (Sentry, ADR-087)

The code sends errors to Sentry only where the Worker has the secret `SENTRY_DSN`; without it nothing is sent, so the site works the same before these steps. What Sentry receives is the name of the error, the lines of our scripts where it happened, the kind of page (`/u/:username`, never the name) and a few tags: never the message, the address, the person or the cookies. Browser errors come through `/api/errors` on our own site.

- [x] **Account and project.** Sign up at sentry.io on the free **Developer** plan (one user). When it asks for the data region, choose one and write it here with the date; it cannot be changed later. Create one project, platform **Cloudflare Workers**, named `sagashelf`. Read the error quota of the Developer plan on sentry.io/pricing and write it here with the date (third-party summaries said 5,000 a month on 2026-12-10). **Done on 2026-12-16:** region **US**; Developer plan with **5,000 errors a month** (seen by the owner in Sentry on 2026-12-16). A new account starts with a Business trial (until 2026-12-31 for this one) and no payment method, so it falls back to the Developer plan by itself.
- [x] **Privacy settings of the project** (Settings, Security & Privacy): turn on **Data Scrubber**, **Use Default Scrubbers** and **Prevent Storing of IP Addresses**. The code already leaves all of this out; these are a second guard. In the organization's settings, check that **Spike Protection** is on. **Done on 2026-12-16**, all four on.
- **What bounds a flood of made-up reports (SAG-358).** A rate limit on the DSN key (project Settings, Client Keys (DSN), Configure) is the direct guard, but Sentry offers it only on the Business and Enterprise plans (Sentry, "Manage your event stream", <https://docs.sentry.io/pricing/quotas/manage-event-stream-guide/>, read 2026-12-31), so it goes away when the trial ends and is not set. On the Developer plan the bounds are, in order: the route's own limiter (`ERRORS_LIMITER`, 5 a minute per address and location), the cap of 20 reports of pages an hour for each isolate (`maxBrowserReportsPerHour` in `server/errors/report.ts`), **Spike Protection** (the item above; Sentry says it does not apply during a trial, <https://docs.sentry.io/pricing/quotas/spike-protection/>, read 2026-12-31) and the quota of 5,000 errors a month (the account has no payment method, so nothing can be charged past it). If the plan is ever Business, set the key's limit and write it here.
- [x] **The DSN** (project Settings, Client Keys (DSN)). Treat it like a secret: never paste it in a chat, a ticket or a file. In **your own PowerShell window** (not through Claude Code's `!`, which uploads an empty value): `npx wrangler secret put SENTRY_DSN` for production and `npx wrangler secret put SENTRY_DSN --env staging` for staging (same DSN; the events say `production` or `staging` in their environment). Check with `npx wrangler secret list` and `npx wrangler secret list --env staging` that the name is there. **Done on 2026-12-16**, the name is on both.
- [x] **Alert rules** (item 5). **Done on 2026-12-16, in the interface Sentry showed then:** alerts are made from **Monitors**, **Error Monitor**, **Connected Alerts**, not from a rule list per project. There is no longer a trigger "seen more than N times in 1 hour" ("Number of events" is only a filter), so the second rule uses **"An issue escalates"** instead.
  - **"New or regressed issue"**: when _a new issue is created_ or _a resolved issue regresses_, all environments, any event, **Notify: Member, the owner**, on every trigger. Choose the person by name: an action that notifies suggested assignees or issue owners reaches nobody here, since the project has no ownership rules.
  - **"Issue escalates"**: when _an issue escalates_, the same action.
- [x] **Test alert, on staging.** Staging's pages report errors only when one happens, so send a made-up report from your PowerShell (it imitates a browser, since robots are not reported). Staging's address is its `workers.dev` address, `https://sagashelf-staging.<account subdomain>.workers.dev` (Workers & Pages, `sagashelf-staging`); there is no `staging.` subdomain of `sagashelf.app`. Give each test a **new error name**: a name Sentry already has goes to the same issue, and a resolved one only regresses.

  ```powershell
  $b = 'https://sagashelf-staging.<account subdomain>.workers.dev'; Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$b/api/errors" -Headers @{ Origin = $b } -UserAgent 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36' -ContentType 'text/plain' -Body '{"kind":"window","name":"SagaShelfTestError","path":"/","frames":[{"file":"/assets/test.js","line":1,"col":1}]}'
  ```

  Since SAG-359 (2026-12-31) staging is behind Cloudflare Access, so this command gets the Access page instead: see "Cloudflare Access" in section 18 for how to send it.

  It answers `204`. Within a few minutes an issue with that name appears in Sentry with environment `staging`, and the email of the new-issue rule arrives. Open the event and check that it has no request, no user and no IP. **Geography: US** on the event is where the Worker sent it from, not the visitor. Then resolve the issue. **Done on 2026-12-17:** the first test (2026-12-16) made its issue as described but sent no email, most likely because the rule did not yet notify the owner by name; a second test with a new name sent its email within minutes. The button **Send Test Notification** of a rule makes a fake issue called "Test Issue" (two of them here); it is not a real error.

- [ ] Once staging passed, do the same against `https://sagashelf.app` only if you want to see production's environment (or wait for a real error). Write the date here.

## 18. Staging (SAG-268)

A second Worker, `sagashelf-staging`, built from `main`, with a Neon branch of its own and the Clerk **development** instance, so a feature can be tried signed in before it reaches production ([ADR-065](adr/065-staging.md)). Staging must never reach the production database, the production Clerk instance or a real webhook. Never paste a connection string or a key into the repository, an issue or a chat.

### Neon

- [x] In the Neon console, count the branches of the project (the Free plan allows 10, counting the main one) and write here which ones exist, by name only.
- [x] Create the branch `staging` from the production branch with **schema only** (no data). Done differently: see the first item of the Cloudflare part. Compute size: the smallest (0.25 CU); scale to zero stays on (5 minutes, it cannot be turned off on Free).
- [x] On the branch `staging`, create a database named exactly `sagashelf_staging`, owned by the same role. The staging seed refuses any other name.
- [x] Two connection strings of that database (database `sagashelf_staging`, not the default one): the **direct** one, used only in your own terminal for the migrations and the seed (the pooler cannot run every statement a migration needs), and the **pooled** one, only for the Worker secret below.
- [x] Apply every migration to it from your terminal (the same one-line pattern as the `apply-migration` skill, with the direct staging string): `npm.cmd run db:migrate`. Check in the SQL Editor of the branch, database `sagashelf_staging`, that `SELECT count(*) FROM drizzle.__drizzle_migrations` equals the number of entries of `drizzle/meta/_journal.json`.
- [x] Load the synthetic data, still with the direct staging string in that terminal: `npm.cmd run db:seed:staging -- sagashelf_staging`. It prints `Seeded 3 users, ...`. It refuses with "does not name the database sagashelf_staging" if the string points elsewhere. Remove `DATABASE_URL` from the terminal afterwards.

### Cloudflare

- [x] The Neon branch `staging` is a **child of `development`** (data and schema), not a schema-only branch: Neon refused a schema-only branch with "root branches limit exceeded" (2026-11-22), because a schema-only branch is a root branch. `development` holds test data only, and the database `sagashelf_staging` starts empty anyway. Its compute is fixed at 0.25 CU (autoscaling 0.25 to 0.25). The project's branches on 2026-11-22: `production`, `development`, `preview`, `staging`. The migrations (44) and the seed (3 people, 9 titles) were applied that day.
- [x] The Worker `sagashelf-staging` exists, connected to the same GitHub repository (Workers Builds allowed a second Worker on 2026-11-22). Its builds were disconnected after the incident below and reconnected on 2026-11-22 after the deploy guard (#269).
- [x] Reconnect its builds (Settings, Build, connect the same repository), with **exactly**: production branch `main`, build command **`CLOUDFLARE_ENV=staging npm run build`**, deploy command **`npm run deploy:staging`** (it checks the build and then deploys exactly `build/server/wrangler.json`), builds for non-production branches **off**. Send the agent a screenshot of the build settings **before** the first build. `npm run deploy:staging` refuses any build that is not the staging configuration (`scripts/check-staging-build.ts`), so a wrong build command fails the build instead of taking the domain.
- **Incident, 2026-11-22, 13:48 to about 14:21 Mexico City time.** The first build of `sagashelf-staging` ran with the dashboard's default build command, `npm run build`, so it built the **production** configuration. Workers Builds deploys to the Worker it is connected to whatever name the built configuration has, so it deployed that configuration as `sagashelf-staging`, and the deploy **moved the custom domains `sagashelf.app` and `www.sagashelf.app` to it**. The crons failed on the limit of 5 ("only partially updated ... Successful trigger changes were not rolled back"), so the build showed as failed while the domains stayed moved. The site answered from a Worker without secrets: pages with the database or a session gave 503, nothing was written. **The dashboard kept showing both domains on `sagashelf`** the whole time. It was found by `wrangler tail sagashelf-staging` (the requests to the apex arrived there) and by comparing `/api/health/database` on `sagashelf.<account subdomain>.workers.dev` (200) and on `sagashelf.app` (503). It was fixed by deploying `main` again to production from the agent's terminal with the owner's yes (`npm run build`, then `npx wrangler deploy`), which attached the domains to `sagashelf` again.
- [x] After the first build (checked 2026-11-23, SAG-268), check that `https://sagashelf.app/api/health/database` still answers 200, then open `https://sagashelf-staging.<account subdomain>.workers.dev/`: the home page loads, and the response has `X-Robots-Tag: noindex, nofollow`. In Settings, Triggers, there is **no** Cron Trigger and no custom domain.
- [x] Secrets, each with `npx wrangler secret put <NAME> --env staging` in **your own PowerShell window** (it asks for the value; never type it in the command). **Not through Claude Code's `!` prefix**: that shell cannot ask, so wrangler reads an empty value and still prints "Success" (2026-11-23; staging stayed at 503 until it was set again): `DATABASE_URL` (the pooled string of `sagashelf_staging`), `CLERK_SECRET_KEY` (the `sk_test_` key of the **development** instance), and, after the Clerk step, `CLERK_WEBHOOK_SIGNING_SECRET`. Optional: `TMDB_READ_ACCESS_TOKEN` to add titles from a search. Leave `OPEN_LIBRARY_ENABLED`, `MANGADEX_ENABLED`, `WIKIDATA_ENABLED`, `TVMAZE_ENABLED`, `MANGAUPDATES_ENABLED`, `WEBHOOKS_ENABLED`, `ANALYTICS_ENABLED` and the Sightengine values unset.
- [x] Check with `npx wrangler secret list --env staging` that the names are there (it shows names only).

### Clerk (development instance)

- [x] Configure, Webhooks, Add endpoint: `https://sagashelf-staging.<account subdomain>.workers.dev/webhooks/clerk`, subscribed to `user.created`, `user.updated` and `user.deleted` only. Copy its signing secret into the Worker secret above. An unsigned request must now answer `401`, not `503`.
- [x] Sign up on staging with a test account (email and password, typed by you), never with the usernames `ana_demo`, `bruno_demo` or `carla_demo` or an `@example.test` email of the seed (a reset would then fail on the duplicate), one for each case to try: a public profile, a Private profile and a Total privacy profile. Check that each one has its row in `users` of `sagashelf_staging`. **Each account needs its own inbox**: `users.email_canonical` drops the dots and anything after a `+` of a Gmail address, so `name+a@gmail.com` and `name+b@gmail.com` are the same email and the webhook rejects the second account (it then exists in Clerk with no row). A `+` on another provider (Outlook, Hotmail) is a different address. In the database, Private is `friends` and Total privacy is `private`. Done 2026-11-23: three accounts, one per case.
- [x] For the administrator only, in the SQL Editor of the branch `staging`: set `role = 'admin'` on that account's row. The administration also needs a verified Google login: sign in with Google using the same Gmail as the account, and Clerk links it. There is no `/admin` page (it is a 404 for everyone): the administration starts at `/admin/stats`. Done 2026-11-23 on the public test account, so the Private and Total privacy cases stay without the administrator's view.

### Cloudflare Access (SAG-359)

Staging answers only to a person signed in through Cloudflare Access, so nobody else can sign up in the Clerk development instance, spend the provider quotas or wake the staging branch of Neon. Access stops a request before the Worker runs. Set up on 2026-12-31.

- [x] **Zero Trust on the account**, plan **Zero Trust Free** ($0, 50 seats, logs kept 24 hours; read in the plan screen of the dashboard on 2026-12-31). Activating it asks to accept the terms and to authorize charges past the free limits on the card of the account: the owner did that step. The team domain is one for the whole account, so every project of the account shares it: `mosebit.cloudflareaccess.com` (Zero Trust, Settings, Team domain; Cloudflare first gave a random name, and Edit changes it).
- [x] **Access on the Worker**: Workers & Pages, `sagashelf-staging`, tab **Security**, **Enable access**, scope **All traffic**, policy **Cloudflare account** (only members of this Cloudflare account), session of 24 hours, **Apply Access**. It covers the `workers.dev` address of the Worker and its preview URLs. It made one application in Zero Trust, Access controls, Applications: "sagashelf-staging - Cloudflare Workers".
- [x] **The Clerk webhook stays open.** Clerk cannot sign in, and the route checks the signature itself. A public path cannot be added while the application only has the Worker as its destination ("Add a public hostname to this application to manage public paths"), so: edit the application, **Add public hostname** with the subdomain `sagashelf-staging` and the domain of the account's `workers.dev` (it is in the list), no path; then **Manage public paths**, the pattern `/webhooks/clerk`, **Apply**, and **Save** the application. The pattern is exact: it has no wildcard.
- [x] **Checked on 2026-12-31 with requests that carry no session:** `/`, `/api/health`, `/sign-in`, a `POST` to `/api/collect`, `/webhooks/clerk/x` and `/webhooks/other` answer `302` to the Access page of the team domain; an unsigned `POST` to `/webhooks/clerk` answers the Worker's own `401`; production still answers `200`. The owner signed in with the button **Cloudflare** of the Access page and staging answered.
- [ ] After the database of the project answers again: sign up or change a test account on staging and see in Clerk (Configure, Webhooks, the endpoint, its message log) that the delivery succeeded. Write the date here.
- [x] The preview URLs of the production Worker `sagashelf` (`<version>-sagashelf.<account subdomain>.workers.dev`): the same dialog with the scope **Previews only** and the policy that already exists, "Cloudflare account members", picked from the list. Set on 2026-12-31. With no session a preview URL answered `302` to the Access page on `/`, `/api/health` and `/webhooks/clerk` (no public path there: Clerk's development endpoint points at staging), and the domain of production answered as before.
- **To let somebody in:** the policy takes members of the Cloudflare account, so either invite the person to the account (Manage account, Members), or add an Allow policy to the application with the selector **Emails** and their address (Zero Trust, Access controls, Policies). The Access page offered only the login method **Cloudflare** on 2026-12-31, which needs a Cloudflare account: for a person without one, add another method first (Zero Trust, Integrations, Identity providers; a one-time code by email is one of them, not tried here). Each person who signs in uses one of the 50 seats.
- **What no longer works without a session:** any script against staging (`curl`, `Invoke-WebRequest`, Playwright with a new profile), the test report of the Sentry steps above included. Do those from the browser where the owner is signed in to Access, or create a service token with a Service Auth policy (Zero Trust, Access controls, Service credentials) for that script; none exists, on purpose, since it is one more secret to keep.
- **The Worker does not read the Access identity** (`Cf-Access-Jwt-Assertion`): Access protects every address the Worker has, so there is no other way in to guard. If staging ever gets a custom domain or a route, check that the application covers it.

### What it costs (2026-11-22)

Neon's 100 CU-hours a month are shared by every branch of the project: staging sleeps after 5 minutes without a query and has no cron, so an hour of testing costs about 0.25 CU-hours. Look at it in the usage check of the 15th and the 25th (section 17). Workers requests (100,000 a day) are per account, and each merge now builds twice from the 3,000 build minutes a month.

## 19. Migrations through the workflow (SAG-267)

Migrations reach `sagashelf_staging` and then production through the GitHub workflow **Database migrations**, production after the owner's approval ([ADR-066](adr/066-migration-workflow.md)). The steps, with the SQL and what to do if Neon refuses option A, are in [migrations](migrations.md), "One-time setup". Staging first.

- [x] Neon, branch `staging`: the role of the secret (option A `migrator`, or option B the main role). **Option B**: Neon refused option A (`permission denied to grant role "neondb_owner"`, 2026-11-23).
- [x] GitHub: the environments `staging-db` (branch `main` only) and `production-db` (you as required reviewer, prevent self-review off, no administrator bypass, branch `main` only).
- [x] GitHub: `MIGRATION_DATABASE_URL` in `staging-db` (the **direct** address of `sagashelf_staging`).
- [x] A run from `main` with nothing in `pr_branch`: staging says `None` to apply and the newest applied migration of the handoff. It stops before production (no secret yet): **Reject** or cancel there.
- [x] Neon, production branch: the same role. GitHub: `MIGRATION_DATABASE_URL` in `production-db`.
- [x] A second run, approved: both summaries say `None` to apply and the same newest migration (2026-11-23).
- [x] GitHub: the Actions policy that lets the Migration gate keep `pull_request_target` after 2026-12-02 ([migrations](migrations.md), "One-time setup", step 6; SAG-296, 2026-11-28).
- [ ] After 2026-12-02, the gate still sets its status on a new pull request.
- [ ] The next migration goes through the workflow; then this section is done.

## 20. Google Books (SAG-67)

Google Books answers the book search only when Open Library fails or finds nothing, and nothing it returns is saved ([ADR-073](adr/073-google-books-fallback.md)). It needs an API key: without one Google answers 429 with a quota of 0 (tried 2026-11-30). With no key the feature is off and the search works as before.

- [ ] Google Cloud: a project for SagaShelf (the one of the Google sign-in can be used), **APIs and services, Library, Books API, Enable**.
- [ ] **Credentials, Create credentials, API key.** Restrict it: **API restrictions** to the Books API only. Leave application restrictions at None (the Worker calls from Cloudflare's addresses, which change).
- [ ] **Quotas** of the Books API: set **Queries per day** to a cap you accept (1,000 is plenty for this site). This cap is what stops the calls: the app counts them on `/admin/stats/providers` and logs `search.google_books_quota` when Google says the quota ran out, then stops asking for 15 minutes.
- [ ] Workers secret `GOOGLE_BOOKS_API_KEY`, in **your own PowerShell window** (it asks for the value; never through the `!` prefix): `npx.cmd wrangler secret put GOOGLE_BOOKS_API_KEY`. Check with `npx.cmd wrangler secret list`. Previews Base and staging: leave it unset.
- [ ] Check after the deploy: `/search?q=<a book Open Library does not have>&type=book` shows the section "Resultados de búsqueda de Google Books" with the "Powered by Google" logo, each book links to Google Books, a book with an ISBN on Open Library opens its page there, and the covers load from `/img/google_books/...` with `Cache-Control: private`.

## 21. MangaUpdates (SAG-327)

The number of volumes of a manga comes from MangaUpdates, which needs no key ([ADR-080](adr/080-mangaupdates.md)). MangaDex gives the id of the series, and a job of the **Cron Trigger of the clean-ups** (`20 */6 * * *`) asks 50 series a run (SAG-339). Like the other services it is switched on by a plain variable, `MANGAUPDATES_ENABLED`, so CI and previews never call the real service. Wikidata's number of volumes, the fallback, comes with the Wikidata job and needs no switch of its own.

**Switched off since 2026-12-23 ([ADR-089](adr/089-mangaupdates-off.md)).** MangaUpdates answers the Worker 403 (`{"status":"exception","reason":"Forbidden"}`) while the same request answers 200 from another machine, so the production variable is `false` and Wikidata is the only source. The steps below are kept for the day it is switched on again: the first run then shows in `volumes.failed` whether it still refuses.

- [ ] **Migration `0055_volume_counts`** (a value of the enum `external_provider`, the table `media_mangaupdates` and two columns of `media_wikidata`, all additive) applied through **Database migrations** with the PR open and before the merge: the Wikidata job of the deployed code writes the new columns. Check: `SELECT count(*) FROM information_schema.columns WHERE table_name = 'media_wikidata' AND column_name IN ('volume_count', 'volumes_checked_at')` gives 2, and `SELECT to_regclass('media_mangaupdates')` is not null.
- [ ] Local value in `.dev.vars`: `MANGAUPDATES_ENABLED=true` (name in `.env.example`).
- [ ] **Production** variable `MANGAUPDATES_ENABLED` = `true` (`false` since 2026-12-23, ADR-089), as plain text, in the Worker's Settings, Variables and Secrets, **after** the code is deployed. Not in `wrangler.jsonc`, and kept across deployments by `keep_vars`. Previews Base and staging: leave it unset.
- [ ] Check after the first runs. The ids come with the refresh of the manga (a manga saved before asks MangaDex once more): `SELECT count(*) FILTER (WHERE cross_ids ? 'mangaupdates') AS with_id, count(*) AS manga FROM media_items WHERE type = 'manga'`. Then, a run of the second trigger later, the Worker logs show `volumes.batch` with `found`, `counted`, `noCount` and `failed`, and no `job.failed` for `refresh-volume-counts`; and `SELECT m.title, mu.volume_count, mu.final, mw.volume_count AS wikidata FROM media_items m LEFT JOIN media_mangaupdates mu ON mu.media_id = m.id LEFT JOIN media_wikidata mw ON mw.media_id = m.id WHERE m.type = 'manga' ORDER BY m.title`.
- [ ] Watch for a few days: `stopped: true` in `volumes.batch` means MangaUpdates said 429. Its staff banned apps that asked too often: if it happens, set the variable to `false` and tell the owner before changing anything.

## 22. Profile pictures in R2 (SAG-329)

Uploaded profile pictures live in an R2 bucket served from a custom domain of the zone, straight through the Cloudflare cache, so the **CSAM Scanning Tool** compares them with the lists of known material ([ADR-084](adr/084-profile-pictures-in-r2.md)). `wrangler.jsonc` declares the binding `PICTURES` and the variable `PICTURES_ORIGIN`. A deploy does not fail on a missing bucket: Wrangler creates an empty one with that name and default settings, and no custom domain (it made `sagashelf-pictures-staging` on 2026-12-09). Create the buckets first anyway, and after the first deploy check in each one that its custom domain is the right one.

- [ ] **Before the merge:** create the buckets `sagashelf-pictures` and `sagashelf-pictures-staging` (R2, Overview, Create bucket; location automatic). Previews declare none.
- [ ] **Before the merge:** in each bucket, Settings, Custom Domains, connect `img.sagashelf.app` (production) and `img-staging.sagashelf.app` (staging). Cloudflare writes the DNS record and the certificate. Set **Minimum TLS version** to **TLS 1.2** (1.0 and 1.1 are obsolete; no current browser needs them). Leave the `r2.dev` address **off**: it skips the cache, and so the scan.
- [ ] **Before the merge:** migration `0057_picture_key` (one nullable column of `users`, additive) applied through **Database migrations** with the PR open: the deployed code reads and writes it.
- [ ] **After the deploy:** Caching, Configuration, **CSAM Scanning Tool**, Configure, with an email you read; verify it. By turning it on you accept its terms.
- [ ] **After the deploy:** upload a normal picture of yours on `/settings/profile`, open it in a new tab twice, and in the developer tools read its answer: `cf-cache-status` must say `HIT` on the second one (`MISS` the first time). A `DYNAMIC` or `BYPASS` means the cache does not keep it, so nothing scans it: tell an agent. **Never try the tool with real material**: there is no test image, and having one is a crime.
- [ ] Staging takes pictures only with the Sightengine values set there too (section 18 leaves them unset); without them its page does not offer the upload, which is fine.
- [ ] If Cloudflare's daily email reports a match: scenario G of the [incident plan](incident-plan.md).
