import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

import { stagingBuildProblems, type BuiltConfig } from "./staging-build-check";

/** The configuration a build writes, as the Cloudflare Vite plugin writes it. */
function built(env?: string): BuiltConfig {
  const config = unstable_readConfig({ config: "wrangler.jsonc", env });
  return {
    name: config.name,
    targetEnvironment: env,
    vars: config.vars,
    routes: config.routes,
    route: config.route,
    triggers: config.triggers,
  };
}

describe("stagingBuildProblems", () => {
  it("lets the staging build through", () => {
    expect(stagingBuildProblems(built("staging"))).toEqual([]);
  });

  it("refuses the production build, as made by a plain npm run build (2026-11-22)", () => {
    expect(stagingBuildProblems(built())).toEqual([
      "the Worker name is sagashelf, not sagashelf-staging",
      "the build was not made for the staging environment (build with CLOUDFLARE_ENV=staging)",
      "APP_ENV is not staging",
      "the Clerk key is not one of the development instance",
      "it has routes or custom domains",
      "it has Cron Triggers",
    ]);
  });

  it("refuses a staging build that gained a domain, a route or a cron", () => {
    const staging = built("staging");
    expect(
      stagingBuildProblems({
        ...staging,
        routes: [{ pattern: "sagashelf.app", custom_domain: true }],
      }),
    ).toEqual(["it has routes or custom domains"]);
    expect(
      stagingBuildProblems({ ...staging, route: "sagashelf.app/*" }),
    ).toEqual(["it has routes or custom domains"]);
    expect(
      stagingBuildProblems({ ...staging, triggers: { crons: ["15 * * * *"] } }),
    ).toEqual(["it has Cron Triggers"]);
  });

  it("refuses a configuration with nothing in it", () => {
    expect(stagingBuildProblems({})).toHaveLength(4);
  });
});
