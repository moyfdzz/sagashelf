# SagaShelf

Personal, non-commercial portfolio app to search and track anime, movies, series, books and manga, with "sagas" that group every format of a story. This file holds only public project facts. Personal rules (attribution, secrets, git confirmations) live in each developer's user-level settings; private notes go in `CLAUDE.local.md` (gitignored).

## Stack

TypeScript (strict), React Router v8 (framework mode, SSR) on Cloudflare Workers, Tailwind v4, Zod, Postgres on Neon with Drizzle, Clerk for accounts, Vitest, Playwright, GitHub Actions. Do not propose replacing these.

- React Router v8 comes from the official Cloudflare template. Import from `react-router`, never `react-router-dom` (removed in v8).
- Node 24 or newer (`engines` in `package.json`; `.nvmrc` holds the version that CI, Workers Builds and `nvm` use, ADR-078).

## Commands

| Command                              | What it does                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                        | Local dev server at http://localhost:5173                                                                                        |
| `npm run lint`                       | ESLint                                                                                                                           |
| `npm run format`                     | Prettier (write); `format:check` only checks                                                                                     |
| `npm run typecheck`                  | `wrangler types`, route typegen, the file list of `tsconfig.node.json` and `tsc -b`                                              |
| `npm run knip`                       | Unused files, exports and dependencies (knip, ADR-077); a finding fails `check`                                                  |
| `npm run test`                       | Vitest unit tests                                                                                                                |
| `npm run test:coverage`              | Vitest with coverage; `server/` must stay at 80% or more                                                                         |
| `npm run test:a11y`                  | axe, sideways scroll (also with text at 200% and 220%) and controls of 40 px on the render tests' HTML at 320 px (after a build) |
| `npm run test:e2e`                   | Playwright on desktop, Pixel 7 and a tablet: axe and a no-sideways-scroll check (needs `npx playwright install chromium`)        |
| `npm run test:e2e:local`             | The e2e suite like CI (production build, 2 workers, `.dev.vars` moved aside); `-- --a11y` adds `test:a11y`                       |
| `npm run build`                      | Builds the Worker                                                                                                                |
| `npm run db:up`                      | Starts the local Postgres 18 (Docker); `db:down` stops it                                                                        |
| `npm run db:generate` / `db:migrate` | Creates a migration from the schema / applies migrations (local unless `DATABASE_URL` is set; asks before a remote one)          |
| `npm run db:seed`                    | Loads synthetic data into the local database only                                                                                |
| `npm run db:seed:staging`            | Resets the staging database to synthetic data, keeping signed-up people; owner only, needs the typed name (ADR-065)              |
| `npm run test:integration`           | Constraint tests on a real Postgres (starts Docker and `db:up` when needed); refuses any database not local and `*_test`         |
| `npm run check:full`                 | `check` plus the integration tests                                                                                               |
| `npm run check:budgets`              | Size budgets of the build (`performance-budgets.json`): gzipped JS per page and CSS; run after a build                           |
| `npm run check`                      | lint, format check, typecheck, knip, test with coverage, build and budgets in order (pre-commit)                                 |

## Folder map

- `app/routes`: UI routes and resource routes (`api.*`, `webhooks.*`), declared in `app/routes.ts`
- `app/components`, `app/lib`: client-safe code. Lint forbids importing `server/` here
- `server/`: database, providers, services, jobs, env. Import it only from route loaders/actions
- `server/db/`: the Drizzle schema (`schema/`, one file per area) and the Neon client. `drizzle/`: migration files. Never edit an applied migration; extensions and indexes Drizzle cannot express go in a custom migration (`drizzle-kit generate --custom`). `db/`: Node-only tooling (integration tests, seed), never bundled into the Worker
- `server/env.ts`: the only place environment variables are validated (Zod). Errors name the variable, never its value
- `workers/app.ts`: Worker entry (`fetch` and `scheduled` handlers)
- `app/locales`: UI text. `es.json` is the source of truth and `en.json` must have exactly the same keys. `app/middleware/i18next.ts` picks the language per request
- `server/testing/`: MSW mock server shared by all tests. Unhandled requests fail the test, so tests never reach the network; each provider adds its fixtures here
- `docs/architecture.md` and `docs/adr/`: the system overview with Mermaid diagrams, and one decision record per major decision. A change to the stack or to a major decision adds a new ADR (and marks the old one as superseded) instead of rewriting history. Facts about third-party limits and license terms are written with their source and the date they were read.
- `docs/agent-notes.md`: what a coding agent must know that does not change between sessions (the owner, the flow of a ticket, the checks, traps of the tools). Read it before writing code. The rules of each area are in `.claude/rules/` (Claude Code loads one when it reads a file of its area) and the rare procedures are skills in `.claude/skills/` (`apply-migration`, `browser-review`). The check of a merged feature is written in the feature's own ticket (`docs/agent-notes.md`). The state of the day is not there: it is in `CLAUDE.local.md` (ignored by git), in the ticket In Progress (see below) and in the memory folder; `/handoff` rewrites the first at the end of a session
- `e2e/`: Playwright tests. Unit tests sit next to the code as `*.test.ts`

## Conventions

- One ticket (`SAG-N`) per branch, cut from an up-to-date `main`, e.g. `chore/SAG-3-app-scaffold`. Tickets are issues of the **private** repository `moyfdzz/sagashelf-tickets`, titled `SAG-N: <title>`, with the issue number equal to N, and a GitHub Project "SagaShelf tickets" (Backlog, In Progress, Done). They were moved from Linear on 2026-11-08 (ADR-046). They are private because they hold findings that are not fixed yet: never copy their text into this public repository, a PR or a commit message. Use `gh issue ... --repo moyfdzz/sagashelf-tickets`. The next free number is the highest issue number plus one.
- Conventional Commits with the ticket as scope: `feat(SAG-12): add saga page`. commitlint enforces the `SAG-N` scope.
- Git hooks (Husky): lint-staged runs ESLint and Prettier on staged files, and commitlint checks the message. Never bypass them with `--no-verify`.
- i18n: Spanish (neutral Latin American Spanish, natural in Mexico; the source of the texts) and English. A public page (home, fixed pages, trending, sagas, titles) takes the language of its address: English bare, Spanish under `/es` (ADR-075); its links go through `useLocalizedPath` or the server path helpers, which take the language. Every other page takes the cookie `locale`, then `Accept-Language`, then Spanish. Never write visible text in a component: add the key to both `es.json` and `en.json` and use `t("...")` (typed keys, a parity test, and an ESLint rule enforce this). Dates, numbers and relative times go through `app/lib/format.ts`, not raw `toLocaleString`.
- Security headers: every Worker response gets them from `server/security-headers.ts`, static files from `public/_headers` (a test keeps both equal), and pages get a CSP with a per-page nonce in the production build only. A feature that needs another origin adds exactly that origin to one CSP directive, in its own ticket, with a test. Write endpoints are rate limited with `rateLimit(getWriteLimiter(), ...)`, check the `Origin`, and reject bodies over a small limit.
- CI (GitHub Actions) runs Quality (`npm run check`), Integration (the database tests on a Postgres 18 service container), E2E on the production build (with `npm run test:a11y`), Lighthouse on the pages that need no database and, from a throwaway Postgres with the seed, a search, two titles (one with no synopsis), a saga and a profile (ADR-083; it fails the job on a budget, but it is not a required check), the PR title through commitlint, the Migration gate (its own workflow on `pull_request_target`, see below), Security (gitleaks, CodeQL, dependency review), and a daily `npm audit` of production dependencies that fails on high or critical but is not required. The PR title becomes the squash commit message, so it must follow Conventional Commits with the `SAG-N` scope.
- Migrations reach staging and production through the manual workflow **Database migrations** (`.github/workflows/migrate.yml`): staging first, production after the owner's approval in GitHub ([docs/migrations.md](docs/migrations.md), ADR-066). Every migration is applied before the merge: a PR that touches `drizzle/` keeps the required status `Migrations applied to production` pending until that workflow, run with its branch, marks its head commit (ADR-070); a push after that needs another run. Every migration file has its SHA-256 in `drizzle/applied-sha256.json`.
- GitHub Actions are pinned to a full commit hash with the version in a comment. Dependabot proposes updates weekly; never switch a pin to a floating tag.
- ESLint stays on v9 because `eslint-plugin-react` and `eslint-plugin-jsx-a11y` do not support v10 yet.
- Schema changes: edit `server/db/schema`, run `npm run db:generate`, read the SQL it produced, and add a test for any new constraint to `db/`. Never paste a connection string into a file or a chat; set `DATABASE_URL` in your own terminal.
- Design rules (ADR-033): a route reads, calls and answers; a data function is one statement; a rule used twice is written once in a shared place; a file over 600 lines is split. `app/architecture.test.ts` lists the files that still break a rule, and the list may only shrink.
- Before each commit: `npm run check`, then review `git diff --staged`. Stage named files, never `git add .`.
- PR with squash merge. The PR description says what changed, why, and how it was checked.
- Secrets never go in the repo: names only in `.env.example`; real values in `.dev.vars` (local) or Workers secrets.
