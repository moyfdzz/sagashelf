# ADR-077: knip blocks dead code in `npm run check`

- **Status:** Accepted
- **Date:** 2026-12-03
- **Implementation:** Done (SAG-199): `knip.json`, the script `knip`, and its step in `npm run check`
- **Tickets:** SAG-199, SAG-194
- **Related:** [ADR-033](033-design-rules.md) (a file says what is really public), [ADR-029](029-discord-webhooks.md) (a helper nobody used)

## Context

The review of 2026-11-08 found dead code only because someone ran [knip](https://knip.dev) once by hand: exports that only their own file used, functions only their own test called, a translation key with no reference, and two protections no code applied (SAG-194 to SAG-197). Nothing stopped it from coming back. SAG-194 cleaned what knip 5 found (287 exports lost their `export`, the dead code went), so on 2026-12-03 the repository had no finding left but three false positives.

## Decision

Decided with the owner on 2026-12-03: knip **blocks**, as a step of `npm run check`, which every commit runs by hand first (`CLAUDE.md`) and the required Quality job of CI runs on every push. The Husky hook runs only lint-staged and commitlint, so a commit made without `npm run check` meets knip in CI. No new workflow and no new Action: the Quality job already runs `npm run check`.

- **knip 6** (6.51.0 when added), a development dependency kept to its version by `package-lock.json`. It found 38 exports and types that knip 5 did not see (each used only in its own file); they lost their `export` in the same PR, and two arrays that existed only to give a type became the type.
- **`knip.json`** in the repository. Its plugins for React Router, Vitest, Vite, Playwright and Wrangler find the route modules, the tests and the configs by themselves. It adds as entries what they cannot see: the integration tests of `db/` (their own Vitest config), `scripts/build-icons.mjs` (run by hand, ADR-013; every other script is found through `package.json` and the workflows, so one that loses its last caller is reported), and `app/testing/e2e-harness.tsx`, which `e2e/harness/mount.ts` bundles by its path. The false positives of knip 5 (`cloudflare:workers`, `app/locales/i18next.d.ts`) no longer appear.
- **Full mode**, not `--production`: a test counts as a use. About 100 constants are exported only so their tests read them (`pageSize`, `maxAttempts`, `rowsPerRun`...), and the owner chose to keep them (SAG-194).
- It runs **after the typecheck**, which writes the types React Router generates (`./+types/...`) that the routes import.
- Cost: about 10 seconds a run on the owner's machine.

**When it fails:** remove the `export` (or the code) it names. If the use is real but knip cannot see it (a file loaded by its path, a module read by a tool), add it to `entry` in `knip.json` with a comment in the PR saying why; never silence a finding to pass.

## Limits

knip does not see a translation key built at run time (``t(`prefix.${x}`)``), an unused table or column, or an unused environment variable. Those stay as checks by hand: the parity test of the locales, the review of a schema change, and `server/env.ts`.

## Alternatives considered

- **An informational job that never fails**, like Lighthouse. Cheaper to keep, but a warning that does not block is easy to ignore, and the repository is clean today, so blocking costs no noise.
- **Nothing**, and a review by hand every few months: what SAG-194 showed does not hold, since the findings grew between 2026-11-08 and 2026-12-03 (from 192 to 294 with knip 5).
- **knip 5**, the version of the first review: it misses the 38 exports knip 6 finds.
