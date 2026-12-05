# ADR-078: Node 24 is the minimum, written once in `.nvmrc`

- **Status:** Accepted
- **Date:** 2026-12-05
- **Implementation:** Done (SAG-208): `engines` `>=24.21.0`, `@types/node` 24, `.nvmrc`, and every workflow reads it with `node-version-file`
- **Tickets:** SAG-208
- **Related:** [ADR-001](001-runtime-react-router-on-workers.md) (its line "Node 22.22 or newer" is superseded here), [ADR-010](010-ci-cd-and-repository-rules.md) (CI and Workers Builds)

## Context

`package.json` promised Node 22.22 or newer, and `@types/node` was kept on 22 so the types would not offer what 22 lacks. Every CI job ran Node 24, and so did the production build: the lowest version the project promised was never tested, so code using something only Node 24 has would pass every check and break for a person on 22. Nothing wrote the version down for a person or a tool to pick up: there was no `.nvmrc`.

Node only runs the tools here (the build, the tests, the scripts, the migrations). The Worker runs on workerd, not Node, so the version does not reach production code.

What was true on 2026-12-05:

- **Node's schedule:** 22 is in maintenance and ends on 2027-04-30; 24 entered maintenance on 2026-10-20 and ends on 2028-04-30; 26 is the active LTS since 2026-10-28 and ends on 2029-04-30.
- **Workers Builds** preinstalls Node 22.23.4 and 24.22.1, uses 24.22.1 by default, and takes the version from `.nvmrc` or `.node-version` in the root, or from the build variable `NODE_VERSION`. It has no Node 26.
- **The dependencies:** every one of the 1,044 entries of `package-lock.json` that states `engines.node` accepts 24.0.0, 24.21.0, 24.22.1 and 26.0.0, except `@img/sharp-win32-ia32`, the optional binary of `sharp` for 32-bit Windows, which is never installed here and does not accept 22 either. The strictest are React Router 8 (`>=22.22.0`) and Vitest 5 (`^22.12.0 || ^24.0.0 || >=26.0.0`). Every package that takes `@types/node` as a peer accepts 24.
- **The owner's machine** runs 24.21.

## Decision

- **Node 24 is the minimum:** `engines` is `>=24.21.0` and `@types/node` follows it (24). The floor is the lowest 24 that runs every check (the owner's machine): CI and Workers Builds take the newest 24, so a lower 24 would be a promise nobody tests. Dependabot still holds `@types/node` back from a new major, since the types follow the minimum, not the latest.
- **The version is written once, in `.nvmrc` (`24`).** Every `actions/setup-node` reads it (`node-version-file: .nvmrc`), Workers Builds reads it for the production and preview builds, and nvm or fnm read it on a developer's machine. CI takes the latest 24 on each run, as `node-version: 24` did.
- A workflow that runs the code of `main` (`migration-gate.yml` on `pull_request_target`, `migrate.yml` by hand) reads `main`'s `.nvmrc`, so a pull request cannot change the Node of those jobs.

## Alternatives considered

- **Test the promise: a matrix of 22 and 24.** It keeps 22 working, but doubles the Quality job for a version that ends in under five months, that no part of the project runs on, and that the production build does not use.
- **Test only 22.22 in CI.** CI would then differ from the production build and from the owner's machine, the opposite of what the check is for.
- **Node 26.** It is the active LTS, but Workers Builds does not preinstall it, so the production build would not use it, and CI and production would differ again. Revisit when Workers Builds offers it.
- **Keep `node-version: 24` in each workflow and add `.nvmrc` beside it.** Two places that must agree; the file alone cannot drift.

## Consequences

- What `engines` promises is what CI, the production build and the owner's machine run: the same major, from 24.21 up. The patch can differ between them, since `.nvmrc` holds only the major (both CI and Workers Builds take the newest 24 the day they run, from different mirrors, so they can be a release apart: 24.22.3 and 24.23.0 on the same day); pinning a patch would need a hand update for every release, and Dependabot does not update `.nvmrc`.
- A person on Node 22 gets npm's engine warning (there is no `engine-strict`, so it does not stop the install). Nothing of the project was found to need 24; the promise is narrowed to what is tested.
- `@types/node` 24 brought `undici-types` 7 (types only); the typecheck passed unchanged.
- Moving to 26 later is one line in `.nvmrc`, plus `engines` and `@types/node`, in a ticket of its own, once Workers Builds has it.
- Checked on 2026-12-05 with the change: `npm run check`, `npm run test:integration` and `npm run test:e2e:local -- --a11y` passed on Node 24.21. In the pull request, CI logged "Resolved .nvmrc as 24" and ran 24.22.3, and the preview build of Workers Builds logged `nodejs@24.23.0` and installed it: with `.nvmrc` it takes the newest 24 and installs it (about 4 s) instead of its preinstalled 24.22.1.

## Open questions

- If a `NODE_VERSION` build variable was ever set in the Workers Builds dashboard, it may take precedence over `.nvmrc`: the page gives no order between them. The dashboard was not read.

## References

- Node.js release schedule, <https://raw.githubusercontent.com/nodejs/Release/main/schedule.json> (read 2026-12-05).
- Workers Builds build image, <https://developers.cloudflare.com/workers/ci-cd/builds/build-image/> (read 2026-12-05; the page metadata says it was modified on 2026-10-29).
