---
name: browser-review
description: Set up and run a review of the signed-in pages of SagaShelf in a real browser (staging or the local dev server, database branch, test data, signing in, language, what to measure). Use before opening the library, settings, social or admin pages with Playwright or Chrome.
---

# A review in a real browser

## Staging or the local dev server

Decided with the owner on 2026-12-17 (SAG-347).

- **Staging is the default for anything already in `main`.** The Worker `sagashelf-staging` (ADR-065, `docs/edge-setup.md` section 18) is built from `main` after each merge, so it is what production will be. It needs no setup: it has its own database, `sagashelf_staging`, with the synthetic seed, and the Clerk development instance with the owner's three test accounts (a public profile, which is also the administrator; a Private one; a Total privacy one).
- **The local dev server is for a branch before its merge**, because staging does not build branches. Use it also for a test that could damage staging's data, or when staging is down. "The database" and "The data" below are its setup.
- A branch reaches staging before its merge only when the owner asks for that deploy (`CLOUDFLARE_ENV=staging npm run build`, then `npm run deploy:staging`); the next merge puts `main` back. Do not offer it as the routine.

## On staging

- **The address** is the `workers.dev` address of `sagashelf-staging`. The account subdomain is not written in the repository: ask the owner for the address. Check that it is staging and not production: `/sign-in` serves a Clerk key that starts with `pk_test_`. After a merge, wait for the `Workers Builds` check of `sagashelf-staging` on the merge commit before reviewing.
- **Cloudflare Access comes first** (SAG-359, 2026-12-31): staging answers only to a member of the owner's Cloudflare account, with a session of 24 hours. In the owner's Chrome the Access page shows the button **Cloudflare**; the owner presses it, never the agent. A script, `curl` or a browser with a new profile gets a `302` to the Access page and nothing of the app, except `/webhooks/clerk`.
- **Signing in:** the owner types the email and the password of a test account in the browser. Never ask for them in the chat and never store them. The administration (`/admin/stats`) also needs the Google login of that account, which an automated browser cannot do ("Signing in" below): review it with Claude in Chrome in the Chrome profile where the owner is signed in (`docs/agent-notes.md`, "Checks by hand with Claude in Chrome"). A review between two accounts (a friend request, a block) needs each one signed in in its own browser profile.
- **Test data:** create and delete what the review needs, named so it can be found ("Prueba SAG-N ..."). Delete it when the review ends, or list what stays in `CLAUDE.local.md`. Never sign up with a username or an `@example.test` email of the seed. Leave the owner's test accounts as they were (privacy level, role); a ban ends the account's sessions. The reset of the data (`npm run db:seed:staging`) is the owner's.
- **What staging does not have:** no Cron Trigger, so no job runs by itself; the providers behind a flag and the picture upload are off unless the owner set their values; its pages refuse to be framed, so a width of 320 px is measured with a script or on a real phone.

## The database

- The dev server uses Neon over HTTPS, so the local Docker Postgres does not work for it. Use a **schema-only Neon branch**: the owner creates it and puts its pooled string in `.dev.vars` (never read that file). The Neon branch `development` holds test data; do not point `.dev.vars` at it without asking.
- A schema-only branch leaves `drizzle.__drizzle_migrations` empty: before `db:migrate`, insert the last migration by hand (`hash` is the SHA-256 of that migration's `.sql` file, `created_at` its `when` in `drizzle/meta/_journal.json`). Check the tables first. The owner runs these statements in the Neon SQL Editor with the right branch selected.

## The data

- `db/seed.ts` refuses a non-local database and starts with a `TRUNCATE`: do not work around it.
- `users` rows are created only by the Clerk webhook, which does not reach localhost, so the owner inserts them by hand: the test account (its Clerk id is not a secret) and made-up people with `example.test` emails. Privacy levels are `public`, `friends` and `private`; `private` is Total privacy (a 404 for everyone, by design).
- `/admin` needs `role = 'admin'` **and** a verified Google login; set the role back to `user` when the review ends.
- Titles and library entries are made through the app (`/library/add-external` from a search result).

## Signing in

- Google refuses a browser driven by automation ("This browser or app may not be secure"). Do not try to hide the automation: use a Clerk test account with email and password, typed by the owner.
- A Chromium started with `--remote-debugging-port=9222` keeps that session for scripts that connect with `chromium.connectOverCDP`; close it when done.

## Language

The `locale` cookie is a react-router cookie: a raw `locale=es` set from outside is ignored. Set the browser locale (`es-MX`, `en-US`) or press the language button. At 1280 px the buttons read "Español" and "English", and the header has two copies of the form (pick the visible one).

## Traps of the tools

In Chrome's device mode the clicks sent over CDP hang: measure with scripts. Dark Reader recolors the page and adds hydration errors: turn it off for `localhost`. A window-resize tool can report success and leave the viewport unchanged: check `innerWidth`. A classic scrollbar takes 15 px, so a 320 px window has 305 px of layout. Before reading the console of the dev server, load one page to warm Vite: the first load can answer 504 "Outdated Optimize Dep" and not hydrate at all. React Router removes its dev-only critical CSS `<link>` after hydrating, so look for it in the server HTML, not in the DOM (SAG-229). On Windows, stopping a background `vite preview` or `npm run dev` from the agent's shell can leave its `node` listening: a new preview then refuses the port while the old build keeps answering (SAG-310 read the old headers that way). Check the port with `netstat -ano` and stop only the `node` whose command line you started.

## What to measure

`scrollWidth` against `clientWidth`, elements whose right edge is past the viewport, the height of every link and button, the contrast of each text against its real background (test the detector on a known bad pair first), and whether each focused element has an outline. One run of 192 page and size combinations takes about 6 minutes.
