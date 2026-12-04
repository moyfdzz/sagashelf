import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

/**
 * The staging Worker (SAG-268, ADR-065) is resolved the way a deployment resolves it. Bindings are
 * not inherited by an environment, and `routes` and `triggers` are, so a change to the top level of
 * wrangler.jsonc can break staging or hand it production's domain and jobs without anybody seeing.
 */
const production = unstable_readConfig({ config: "wrangler.jsonc" });
const staging = unstable_readConfig({
  config: "wrangler.jsonc",
  env: "staging",
});
const previews = production.previews;

function limiters(config: { ratelimits?: { name: string }[] } | undefined) {
  return (config?.ratelimits ?? []).map((limit) => limit.name).sort();
}

function namespaces(
  config: { ratelimits?: { namespace_id: string }[] } | undefined,
) {
  return (config?.ratelimits ?? []).map((limit) => limit.namespace_id);
}

describe("the production Worker (SAG-210, ADR-011)", () => {
  it("answers only on its domain, and keeps the preview URLs that pull requests use", () => {
    expect(production.workers_dev).toBe(false);
    // Written, so a deploy does not keep whatever the Worker had before.
    expect(production.preview_urls).toBe(true);
    expect(production.vars.APP_ENV).toBe("production");
    expect(production.routes).toEqual([
      { pattern: "sagashelf.app", custom_domain: true },
      { pattern: "www.sagashelf.app", custom_domain: true },
    ]);
  });
});

describe("the staging Worker", () => {
  it("is a Worker of its own on workers.dev, with no domain and no Cron Trigger", () => {
    expect(staging.name).toBe("sagashelf-staging");
    expect(staging.workers_dev).toBe(true);
    expect(staging.routes ?? []).toEqual([]);
    expect(staging.route).toBeUndefined();
    expect(staging.triggers.crons ?? []).toEqual([]);
  });

  it("uses the Clerk development instance, never the production one", () => {
    expect(staging.vars.APP_ENV).toBe("staging");
    expect(staging.vars.CLERK_PUBLISHABLE_KEY).toMatch(/^pk_test_/);
    expect(staging.vars.CLERK_PUBLISHABLE_KEY).not.toBe(
      production.vars.CLERK_PUBLISHABLE_KEY,
    );
    expect(staging.vars.CLERK_JWT_KEY).not.toBe(production.vars.CLERK_JWT_KEY);
  });

  it("declares every rate limiter of production, with counters nobody else uses", () => {
    expect(limiters(staging)).toEqual(limiters(production));
    expect(limiters(previews)).toEqual(limiters(production));

    const all = [
      ...namespaces(production),
      ...namespaces(previews),
      ...namespaces(staging),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});
