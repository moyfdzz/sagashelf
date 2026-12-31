# ADR-065: A fixed staging Worker with its own Neon branch and the Clerk development instance

- **Status:** Accepted
- **Date:** 2026-11-22
- **Implementation:** Partial (SAG-268): the code and the configuration are in the repository; the Neon branch, the Worker, its secrets and the Clerk endpoint are made by the owner with the steps of `docs/edge-setup.md`, section 18
- **Tickets:** SAG-268, SAG-225 (signed-in e2e tests, later), SAG-265 (production checks)
- **Builds on:** [ADR-002](002-data-postgres-neon-drizzle.md) (Neon, migrations by hand), [ADR-003](003-auth-clerk.md) (Clerk and its webhook), [ADR-011](011-edge-security-and-domain.md) (the domain and `workers.dev`)

## Context

The signed-in pages could only be tried in production. The CI e2e has no database and no session, and every feature reached real people before anybody signed in had used it; the list of production checks (SAG-265) kept growing.

The previews of Workers Builds looked like the answer, and were read first (2026-11-22, from the repository; the dashboard values were not read):

- They already use the Clerk development instance (`previews.vars` of `wrangler.jsonc`) and a Neon database ("one branch for previews and CI", ADR-002). A preview reached it once, on 2026-10-22, when Clerk's example event was written to `processed_webhooks`.
- **The Clerk webhook cannot follow them.** A preview URL is `https://<branch>-sagashelf.<subdomain>.workers.dev`, it changes with every branch and answers 404 once the branch is deleted. A sign-up only creates its `users` row when the endpoint points at that exact preview, and a signed-in person without a row gets a 403. A real sign-up on a preview was never made.
- **Their database is behind.** Migrations are applied by hand to production only, and `docs/edge-setup.md` says the preview database was never checked; production is at `0043`.
- **The production session does not reach them** (another Clerk instance on another host), so each preview needs its own sign-up.
- A secret added to Previews Base does not reach a preview that already exists (edge setup, section 9).

Which Neon branch the `DATABASE_URL` of Previews Base names was not read (the dashboard shows it, `wrangler` lists only production's secret names).

## Decision

Decided with the owner on 2026-11-22 ("sí a lo recomendado").

- **A second Worker, `sagashelf-staging`**, from `env.staging` of `wrangler.jsonc`: on `workers.dev` only, `APP_ENV=staging`, the public values of the Clerk development instance, its own rate limit counters (`3001` to `3005`), **no Cron Trigger** (the account has 5 and 4 are used; a job is run there by hand) and no custom domain. `routes` and `triggers` are inherited by an environment, so both are set empty; bindings are not inherited, so each limiter is declared again. `server/wrangler-config.test.ts` reads the configuration as a deployment resolves it and fails if staging gets a domain, a cron, the production Clerk keys, a missing limiter or a counter of another environment.
- **Built from `main` by Workers Builds** with `CLOUDFLARE_ENV=staging npm run build` and `npx wrangler deploy` (the Cloudflare Vite plugin picks the environment when it builds, not when it deploys). Staging is always "what production will be". If Workers Builds cannot connect the same repository to a second Worker, a GitHub Actions workflow with a Cloudflare token does it, after the owner's yes. _Changed on 2026-11-22 after the incident below: the deploy command is `npm run deploy:staging`._ Staging is always "what production will be". If Workers Builds cannot connect the same repository to a second Worker, a GitHub Actions workflow with a Cloudflare token does it, after the owner's yes.
- **A Neon branch `staging` with a database of its own, `sagashelf_staging`.** The branch is made from production with **schema only** (no real data) _(changed on 2026-11-22: Neon refused a schema-only branch with "root branches limit exceeded", since such a branch is a root branch, so `staging` is a child of `development`, which holds test data only; the database `sagashelf_staging` still starts empty)_; the new database starts empty and `npm run db:migrate` applies every migration from `0000`, so the migrations table needs no hand edits. Its compute is the smallest (0.25 CU) and, with no cron, it sleeps unless somebody uses staging.
- **A seed of its own, `npm run db:seed:staging -- sagashelf_staging`** (`db/seed-staging.ts`). `db/seed.ts` still refuses any database that is not local. The staging seed runs only when the owner types the name and both the connection string and `current_database()` name `sagashelf_staging`, which production is never called. It never truncates `users`: the people who signed up keep their row (and their role), every other table of `public` is emptied, the made-up people (`seed_` Clerk ids) are deleted, and the synthetic data of the local seed (`db/seed-data.ts`) is inserted again, all in one transaction.
- **No `workers.dev` host may be indexed.** Every Worker response from a `*.workers.dev` host (staging, the previews, production's `workers.dev` address) carries `X-Robots-Tag: noindex, nofollow` (`isIndexableHost` in `server/host.ts`). The apex, `www` (a redirect) and `localhost` stay indexable: Lighthouse scores SEO on `localhost`, and the first version of this PR, which kept out every host but the apex, failed its SEO budget on all four pages. Static files keep the headers of `public/_headers`, which are the same for every host.
- **The Clerk development instance** gets one endpoint, `https://sagashelf-staging.<subdomain>.workers.dev/webhooks/clerk`, that does not change. Test accounts use email and password, typed by the owner.
- **Signed-in Playwright tests against staging are a later ticket** (SAG-225 decides how).

## Alternatives considered

- **Make the previews work.** Each branch would need its own Clerk endpoint, its own migrated database and its own secrets, by hand, for a URL that lives a few days. A fixed Worker is set up once.
- **Reuse the Neon branch `development`.** It has test data nobody has listed, and the owner asked that nothing point at it without asking. A new branch starts clean.
- **A schema-only branch and its default database.** It would need the migrations table filled by hand before `db:migrate` (the browser review skill does this), and the seed could not tell it from production by name.
- **A seed that truncates everything, like the local one.** Every reset would remove the rows of the test accounts, and they would get a 403 until Clerk sent an update.
- **`noindex` by `APP_ENV`.** It would also need the previews and production's `workers.dev` address listed; the host says it once. **Every host but the apex**, the first try: it also marked `localhost`, where Lighthouse measures production's SEO.

## Consequences

- The owner can try a feature signed in before it reaches production, against data that is not real.
- **Staging spends from the same budgets as production.** Neon's 100 CU-hours a month are per project and shared by every branch: a staging compute of 0.25 CU awake for an hour of testing costs about 0.25 CU-hours (plus the 5 minutes before it sleeps), so it matters only if staging is left awake for days. The 100,000 Workers requests a day are per account. Each merge builds twice (production and staging) from the 3,000 build minutes a month, one build at a time.
- The Neon project has a limit of 10 branches; staging takes one.
- Staging runs no job by itself: the refresh of titles, the import queue and the webhooks run only when somebody triggers them by hand.
- A new rate limiter must be declared three times (production, previews, staging), and the test says so.
- Production's `workers.dev` address now asks search engines to stay out, which it should have done since the custom domain (ADR-011).

## The incident of the first build (2026-11-22)

- **What happened.** The staging Worker was connected with the dashboard's default build command, `npm run build`, so the build was the production configuration. Workers Builds deployed it to the connected Worker, `sagashelf-staging`, even though the configuration names `sagashelf`, and the deploy moved the custom domains `sagashelf.app` and `www.sagashelf.app` to it. The four crons failed on the account limit of 5, Wrangler said the triggers were "only partially updated" and did not roll back, and the domains stayed moved. From 13:48 to about 14:21 (Mexico City) the site answered from a Worker without secrets: pages with the database or a session answered 503, and nothing was written anywhere.
- **What misled.** The dashboard kept listing both domains on `sagashelf` and none on `sagashelf-staging`. The facts came from `wrangler tail` of each Worker and from the database health check on `sagashelf.<account subdomain>.workers.dev` (200) against `sagashelf.app` (503).
- **The fix.** A deploy of `main` to production from the agent's terminal, with the owner's yes, which attached the domains to `sagashelf` again; the staging builds were disconnected.
- **So that it cannot happen again.** The deploy command of staging is `npm run deploy:staging`: `scripts/check-staging-build.ts` reads the configuration the build wrote and refuses anything but staging's (name, environment, `APP_ENV`, a `pk_test_` key, no route or domain, no cron; `server/staging-build-check.ts`), then `wrangler deploy --config build/server/wrangler.json` deploys that very file, never the redirect or the root `wrangler.jsonc`. A wrong build command now fails the build before anything is deployed. The rules are unit tested against both environments as `wrangler.jsonc` resolves them; the check was run by hand on a real production build (refused) and a real staging build (accepted) on 2026-11-22, but no test reads a fresh build output, so a change in what the Cloudflare Vite plugin writes (for example `targetEnvironment`) would show up as a refused staging deploy, never as a deploy of the wrong configuration.

## Update (SAG-359, 2026-12-31, owner's choice)

Staging is behind Cloudflare Access. It was open to anybody who had its address, which is written in these docs: a stranger could sign up in the Clerk development instance and spend the provider quotas, the picture moderation and the compute hours that staging shares with production (see "Consequences").

- **Access on the Worker, for all its traffic**, with the policy "Cloudflare account": only a member of the owner's Cloudflare account gets in. It stops a request before the Worker runs, so a refused visit costs no compute and wakes no database.
- **`/webhooks/clerk` is a public path**: Clerk cannot sign in, and the route checks the signature of each delivery.
- **Not chosen: an allow list in Clerk.** It only stops a sign-up; every page would still answer and wake the database.
- **No service token.** A script cannot reach staging any more; a review uses the browser where the owner is signed in. One can be made when a script needs it.
- **The Zero Trust plan is the free one** (50 seats). Its team domain is one for the whole Cloudflare account.

The steps and what was checked are in [`../edge-setup.md`](../edge-setup.md), section 18, "Cloudflare Access".

## Open questions

- ~~Can one repository be connected to two Workers in Workers Builds?~~ Yes: the owner connected `sagashelf-staging` to the same repository on 2026-11-22.

- Does the Clerk development instance limit the number of users, and does "Block email subaddresses" refuse Clerk's test emails (`+clerk_test`)? Not read.
- Which Neon branch the previews use, and whether they should be pointed at staging or left without a database.

## References

- Neon plans, <https://neon.com/docs/introduction/plans> (page updated 2026-11-18, read 2026-11-22): Free plan, "10 branches/project", "100 CU-hours/project/month", "All computes in your project count toward usage", "1 GB/project", scale to zero "5 min inactivity; cannot disable". The page does not mention schema-only branches.
- Workers limits, <https://developers.cloudflare.com/workers/platform/limits/> (read 2026-11-22): Free plan, 100,000 requests a day per account, 100 Workers per account, 5 Cron Triggers per account.
- Workers Builds limits, <https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/> (read 2026-11-22): Free plan, 3,000 build minutes a month, 1 concurrent build.
- Wrangler environments, <https://developers.cloudflare.com/workers/wrangler/environments/> (read 2026-11-22): an environment deploys as a Worker named `<name>-<environment>`.
- Workers Builds, <https://developers.cloudflare.com/workers/ci-cd/builds/> (read 2026-11-22): switching a Worker to another repository needs builds disabled first.
