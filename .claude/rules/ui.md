---
paths:
  - "app/components/**"
  - "app/lib/**"
  - "app/locales/**"
  - "app/routes/**/*.tsx"
  - "app/root.tsx"
  - "app/app.css"
---

# UI rules

- **All visible text** goes in `app/locales/es.json` (source of truth, neutral Latin American Spanish, natural in Mexico) and `en.json` with the same keys, through `t("...")`. Typed keys: a list typed `string[]` breaks a key built from a template string, so keep the literal union. Plurals use `_one`/`_other`; a `count` parameter picks the plural. Dates, numbers and lists go through `app/lib/format.ts`.
- **ESLint traps:** `jsx-no-literals` (also a literal empty `alt`), `no-restricted-imports` (no `react-dom/server` and no `~server/*` under `app/components` and `app/lib`; no `~/*` under `server/`), `no-unused-vars`, `no-control-regex`, `jsx-a11y/*`, `no-non-null-assertion`, `no-useless-escape`, `no-irregular-whitespace`.
- **What is pressed lives in `app/lib/ui.ts`** (`primaryButtonClass`, `secondaryButtonClass`, `dangerButtonClass`, `smallButtonClass`, `secondaryLinkClass`, `tabClass`, `linkClass`, `textLinkClass`): use them.
- **Every control is 40 px high** (SAG-258): `linkClass`, `tabClass`, `segmentClass`, the buttons and icon buttons carry `min-h-10` or `size-10`. Do not put `block` or `inline-block` next to `linkClass` (its `inline-flex` wins) and do not add padding to make it taller. A link inside a sentence (`textLinkClass`) is exempt (WCAG 2.2, 2.5.8). A checkbox whose label is a sibling needs the label at 40 px (`inline-block py-2`) and the box moved down with `mt-3`.
- **A flex link needs `overflow-wrap: anywhere`** (in `linkClass`): in a flex box `break-words` does not shrink the min-content width, and a long username ran 212 px out of a 320 px page. A very long unbroken string elsewhere needs `break-all` or `break-words`.
- **A `grid` with no `grid-cols-*` has an `auto` column that grows to its longest word**, so `break-word` never breaks it: give the narrow layout `grid-cols-1` (`minmax(0, 1fr)`). A link-button whose label can be long uses `wrappingSecondaryLinkClass`, not `secondaryLinkClass` (`nowrap`). The home passed text at 200% locally by 10 px and failed in CI by 4 px (SAG-277): the Linux font is wider, so measure at 220% too.
- **Tailwind generates only classes it can read whole in the code**: never build a class name from pieces.
- **A component of the root layout is mounted again on a client navigation** (SAG-24): state kept in it or in a `useRef` is lost. Anything that must live for the whole document is a module-level singleton started from an effect.
- **The skip link** (SAG-256) is the first thing in the `body` of `app/root.tsx`; it points to `<div id="content" tabIndex={-1}>` (`contentId` in `app/lib/skip.ts`). A new layout keeps that `id` (`app/skip-link.test.ts`, `e2e/skip-link.spec.ts`). It is `sr-only`: a test presses Tab and Enter.
- **The header:** changing the logo size also needs `e2e/navigation.spec.ts` (a floor of 130 px for its width) and `header.render.test.tsx`; run both `reflow.spec.ts` and `navigation.spec.ts` before pushing. To know whether the header fits on one row, draw it with `renderToString` for a made-up signed-in person (unread 0, 5 and 150, `es` and `en`, with and without the administration), load it in Chromium with the CSS of the build and bisect the narrowest width where the bar is under 90 px high; compare with `main` (SAG-261).
- **Look at what you build.** Render the page to static HTML and measure it with Playwright at 320, 390 and 1280 px, light and dark, both languages (`scrollWidth` against `clientWidth`, controls at least 40 px), and take a screenshot. For behavior with JavaScript (a modal, focus, Escape) bundle the component alone with `esbuild` and drive it in Chromium (it found a real bug in the modal).
- **Render tests with numbers in Spanish:** `Intl` does not group 4-digit numbers (`1234`), writes a percent as `75 %` with a thin space, and uses a comma for decimals (`8,5`). Assert on the element (`<dt>..</dt><dd>..`), not loose text: `"1.5"` matched the class `py-1.5`.
- **Motion when a part comes into view (the home, SAG-277)**: the owner preferred an animation that plays by itself to one tied to the scroll (a pinned scene felt stuck). `useRevealOnView` sets `data-reveal` (`still`, `armed`, `play`) and `app/app.css` holds the start state and the transitions. The server draws the end state, and a part already on screen, or for a person who asked for less motion, is never armed. Never fade text with `opacity`: the e2e axe run and Lighthouse do not ask for less motion and read the contrast of an element halfway through; move and uncover it (`translate`, `clip-path` with a negative inset so a focus ring is not cut). No inline styles under the CSP: a per-element value is a class or `:nth-child` with a custom property. An e2e test that something was not armed must wait for hydration first (`e2e/home.spec.ts`).
- **Do not look for a state in a class name**: `toContain("disabled")` also matches the `disabled:` variant; check the attribute (`disabled=""`).
- The base of every page is about 176 KB of gzipped JavaScript: a new dependency in the root shows in all of them (`performance-budgets.json`). So do new keys of `es.json`/`en.json`: about 120 keys of a new page (SAG-270) pushed `/privacy`, the page with the least room, 0.1 KB over its limit.
