---
paths:
  - "e2e/**"
  - "playwright.config.ts"
  - "app/testing/**"
  - "vitest.a11y.config.ts"
  - "scripts/a11y-pages.mjs"
  - "lighthouserc.json"
---

# End-to-end test rules

## Running the suite like CI

`npm run test:e2e:local` (`scripts/e2e-local.mjs`): moves the owner's `.dev.vars` aside and puts it back in a `finally` (never read its values), sets `CI=1` (the production build through `npm run preview`, which builds first) and 2 workers as CI, and ends with `E2E_LOCAL_EXIT=<code>`. Arguments go to Playwright (`npm run test:e2e:local -- e2e/navigation.spec.ts --repeat-each=8 --retries=0`); `--a11y` also runs `npm run test:a11y` on that build. Run it in the background and do not run `npm run build` meanwhile. Plain `npx playwright test` uses the dev server and the owner's `.dev.vars`: not like CI (8 "static file carries the base headers" tests fail without `CI=1`). Local runs with 8 workers failed now and then (SAG-266): the cause was not the server but tests that acted before the page was ready, which a busy machine shows more (below); three full runs with 8 workers had no refused connection. Repeat the whole suite before saying a failure is not yours. A leftover `wrangler dev` or `workerd` process locks `build/server` and keeps port 4173.

## What the CI e2e can and cannot see

- **It has no database and no session.** A page whose loader reads the database is covered by integration, loader and render tests, measured at 320 px from static HTML, and checked by `npm run test:a11y` (SAG-249: it saves the HTML of every render test drawn with `renderToString` and runs axe on it with the CSS of the build; not hydrated, always Spanish. Since SAG-213 a page that scrolls sideways at 320 px fails too, and since SAG-222 a control under 40 px). Run `npm run build` first; it is not part of `npm run check`. CI draws it with Linux fonts, which are wider: before pushing a layout change, run it once with `body, body *` forced to Verdana in the script's HTML (it found two rows that did not fit, which Segoe UI hid).
- **`npm run test:a11y` does not measure inside a `<dialog>` that is closed in the HTML of a render test**: it has no box there (the full-notes dialog of `NotesPreview`). To measure one at 320 px, move it to `<body>` and call `showModal()` in the same `page.evaluate` that measures (SAG-238).
- The signed-in components (`ConfirmDialog`, `NotesPreview`, `AccountMenu`, `SearchBox`) are tested alone in `e2e/components.spec.ts`: `app/testing/e2e-harness.tsx` mounts one, `e2e/harness/mount.ts` bundles it once per worker. A new one goes in the `HarnessName` union (`app/testing/harness-names.ts`) and in `Page` of the harness.
- Lighthouse (its own job) measures home, privacy, community and credits, and, from a throwaway Postgres with the seed behind a local HTTP proxy for Neon's driver (ADR-083), a search, a title with a synopsis and one without (SAG-328), a saga and a profile; not `/contact` (`noindex` on purpose) or a 404. A page added to `lighthouserc.json` that reads the database must exist in the seed: `db/lighthouse-pages.integration.test.ts` checks it.

## Traps

- **Wait for the page before acting on it, and for a form's answer before leaving** (SAG-266, the only tests that passed on a retry in 80 green CI runs, and the failures of 8 workers): a click right after `goto` can land before hydration and do nothing (open a panel with `openMenuIfCollapsed` of `e2e/header.ts`, or wait for a state only React sets, like `data-reveal="armed"`); a part scrolled into view before hydration is drawn still and never plays; a `goto` right after submitting a form cancels its request (`net::ERR_ABORTED`) and nothing is saved, so wait for what the answer changes (`html[lang]`). To prove such a fix, make the race certain: delay the JavaScript (`page.route("**/assets/**/*.js", ...)` with a timeout) and load with `waitUntil: "commit"`; the old test must fail every time.
- **An e2e test that adds an element must add and measure it in ONE `page.evaluate`**: the production build hydrates after `goto` returns and React removes a node it did not draw (SAG-228). Run such a test with `CI=1 --repeat-each=8 --retries=0`.
- **Playwright hides the scrollbars by default**, so width measures lie: launch with `ignoreDefaultArgs: ["--hide-scrollbars"]`. A classic scrollbar takes 15 px.
- **`max-[360px]:` in Tailwind v4 is `width < 360px`**, so 360 px itself gets the wide layout: test the width just below a breakpoint and the breakpoint itself (SAG-224). A "one row" assertion near a breakpoint is made with Arial forced in the same `page.evaluate` that measures (Liberation Sans on Linux, the same widths): it is as wide as phone fonts and the CI. Verdana is wider than any phone font and splits the header at 360 and 420 px, which the owner accepted (SAG-316); use it to find rows that do not fit, not as the bar of a test.
- **A width floor must not depend on the font**: the Linux CI draws wider text (38 px of room against 111 px locally at 1280 px). Assert "one row" by height and keep any floor small (20 px) (SAG-263).
- **A change to the header or the root layout runs the whole suite** (`npm run test:e2e:local`), not only the specs that name it: every page carries it. SAG-226 put a `role="status"` in the header, and `contact.spec.ts` (which asks for "the" status of the page) failed only in CI. A live region of a layout component uses `aria-live="polite"` with no role.
- The strict policy blocks `page.addStyleTag`: change a style with `style.setProperty`.
- The page behind a native modal `<dialog>` is inert, but Tab at its last control leaves the document and comes back: assert that focus never reaches the page behind, not that it stays in the dialog. A `<summary>` has no button role: find it by its label.
- `getByRole("link", { name: /sagas/i })` also matches the logo "SagaShelf": use `{ name: "Sagas", exact: true }`.
- **The rate limiters count per run** (`E2E_CALLER` in `playwright.config.ts`); `--repeat-each` above about 5 on the search tests, or on a test that switches the language (30 writes a minute), shares one budget: split the repeats into separate runs. More in `docs/architecture.md`, end-to-end section.
- **Beacons sent while a page unloads are invisible to Playwright.** Wrap `Blob` and `navigator.sendBeacon` in `page.addInitScript` and save the text synchronously in `localStorage`. The browser fires `pagehide` and then `visibilitychange` (hidden), and `web-vitals` gives its final CLS and INP in the second: ask for every change (`reportAllChanges: true`) and send at the first hide (SAG-254).
- **Brave sends Global Privacy Control by default**, so the tracker sends nothing there: test the analytics in Chrome, Edge or Firefox, signed out. To try `ANALYTICS_ENABLED` in dev, use a throwaway `.dev.vars` in a worktree and delete it after.
- **Projects: desktop, Pixel 7 and a tablet (810 px), all Chromium.** Decide a phone or a tablet by width (`hasMenu` in `e2e/header.ts`, under 1280 px) or `isMobile`, never by the project's name: the tablet has the menu panel and the word "Menú".
- **WebKit was tried and left out (SAG-276, 2026-11-23).** It found no fault of the app, only of testing on plain http://localhost: it obeys the CSP's `upgrade-insecure-requests` there (every CSS and JS file asked over https, "SSL connect error", a bare page; `bypassCSP` does not help), drops the `Secure` `locale` cookie, and its Tab skips links by default. Making it pass took a route that rewrote every page, about 5 more minutes of CI per PR, and it is the newest WebKit, not the older Safari real iPhones run. Safari is checked by hand on a real iPhone (SAG-265). Reconsider only with an https preview.
- Keyboard tests (`e2e/keyboard.spec.ts`): focus order is document order, a ring on every stop; the first stop of every page is the skip link (region `skip`).
