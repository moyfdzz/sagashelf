# ADR-083: Lighthouse on the pages with data, from a throwaway Postgres in CI

- **Status:** Accepted
- **Date:** 2026-12-07
- **Implementation:** Done (SAG-255): the job Lighthouse of `.github/workflows/ci.yml` runs a Postgres 18 service, migrates and seeds it, starts a local HTTP proxy for it, and measures a search, a title, a saga and a profile next to the four pages of SAG-250 (`lighthouserc.json`). `sqlEndpoint` (`server/db/client.ts`) sends the queries of a local database to that proxy.
- **Tickets:** SAG-255 (part of SAG-30)
- **Related:** [ADR-012](012-neon-over-supabase.md) (Neon over HTTP), [ADR-065](065-staging.md) (staging and the previews), [ADR-074](074-search-engines-one-address.md) (what a page tells search engines)

## Context

SAG-250 measured with Lighthouse only the pages that read no database, because the CI has none and the Worker reaches Neon over HTTPS (`drizzle-orm/neon-http`), which a plain Postgres does not speak. The ticket asked whether the preview of a pull request could be measured instead. It was read on 2026-12-07:

- **The previews use a database nobody migrates** (ADR-065): a page that reads a new column fails there.
- **A visit to a title refreshes it**, a write to a real database, and a preview is a remote server, so its numbers would move with the network and the job would fail for nothing.
- **Staging is built from `main`**, so it measures the code after the merge, not the pull request, and its `workers.dev` host answers `noindex` (ADR-065), which fails the SEO score.

## Decision

**The job brings its own database.** It runs a Postgres 18 service (like the job Integration), applies the migrations, loads the synthetic data of `db:seed` (no real person, nothing secret), and starts `local-neon-http-proxy`, which speaks Neon's HTTP protocol in front of it. The build reads a `.dev.vars` the job writes with only that local address, so the production build (`APP_ENV` production, the CSP with its nonce) runs against it.

- **The driver uses the proxy only for a local host.** `sqlEndpoint` sends a query to `http://<host>:4444/sql` when the host of `DATABASE_URL` is exactly `localhost` or `127.0.0.1`, and to Neon's own address otherwise. No variable switches it, so no setting can send the queries of a deployment elsewhere: a Neon address is never local.
- **The image is a community one** (`ghcr.io/timowilhelm/local-neon-http-proxy`, CC0, the source on GitHub), pinned to its digest `sha256:cd2ae14e…` (read 2026-12-07), and it runs only in CI, against a throwaway database. The owner approved it.
- **It is started after the migrations**: at start it writes a schema of its own (`neon_control_plane`) in the database it is given. A database dropped and made again under it answers 502 until the proxy is restarted (found locally). **The role needs a password**, even when Postgres trusts local connections: the proxy reads it from the database and answers 500 ("Failed to read password") for a role without one, so the service sets `POSTGRES_PASSWORD` (found in the first CI run). A step queries through the proxy before Lighthouse, so such a fault shows by name: the search page hides a failure of the database and answers 200.
- **The pages:** `/search?q=dune`, the book Dune (`/media/book/dune-<id>`: the seed gives it a fixed id, and it has a synopsis, so the page has a description), the saga Dune (the seed now gives it three works) and the public profile `ana_demo`. `db/lighthouse-pages.integration.test.ts` checks each address of `lighthouserc.json` against what the seed writes, so a change to the seed cannot leave Lighthouse measuring a 404.
- **The budgets are those of SAG-250** (performance 0.90, accessibility and best practices 0.95, LCP 2.5 s, CLS 0.1), and SEO 0.95 for every page but the search and the profile: both say `noindex` on purpose (ADR-074), which Lighthouse scores 0.54 (`is-crawlable`). They keep every other budget.
- **The job stays not required**, as SAG-250 left it, until it has been steady for a few weeks.

## Measured (2026-12-07, local, the production build, 3 runs each)

| Page                 | Performance | Accessibility | Best practices | SEO  | LCP   | CLS |
| -------------------- | ----------- | ------------- | -------------- | ---- | ----- | --- |
| `/search?q=dune`     | 1.00        | 1.00          | 1.00           | 0.54 | 1.1 s | 0   |
| `/media/book/dune-…` | 1.00        | 1.00          | 1.00           | 1.00 | 1.1 s | 0   |
| `/sagas/dune`        | 1.00        | 1.00          | 1.00           | 1.00 | 1.1 s | 0   |
| `/u/ana_demo`        | 1.00        | 1.00          | 1.00           | 0.54 | 1.1 s | 0   |

The numbers of CI are on its runner, not these; the budgets have room. The data is small (9 titles, no pictures), so the pages are lighter than in production: this measures the code and the shape of the page, not a full library.

## Alternatives considered

- **The preview of the pull request.** No setup, but an unmigrated database, a write to it and a remote server (above).
- **Staging after the merge.** A migrated database, but not the code of the pull request, and `noindex`.
- **A proxy of our own.** The protocol is small, but it is code to keep for a job that a maintained image already does.
- **Change the client to `pg` in CI.** Another driver than the one production runs, so not what is measured.

## Consequences

- The job takes about a minute more (the service, the migrations, the seed and four pages).
- A title with no synopsis has no meta description, so its page scores 0.92 in SEO (the movie Dune of the seed did). Production titles nearly always have one; not changed here. **Update (SAG-328, 2026-12-07):** such a page is now described by its type, year and creators (5 production titles had no synopsis in any language), and the movie Dune of the seed is measured too, with the full SEO assertion.
- The proxy serves the one database it was started with, whatever the port in `DATABASE_URL`: two local databases cannot be told apart through it. Only the Lighthouse job uses it.
- `lighthouserc.json` now needs the database: `npx lhci autorun` on a computer without it measures four 500s.
