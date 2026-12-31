import { createPublicKey } from "node:crypto";

import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

import { normalizeJwtKey } from "./auth/clerk-options";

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

/** The body of each public key of a `CLERK_JWT_KEY`, as the Worker reads the variable. */
function signingKeys(value: unknown): string[] {
  return normalizeJwtKey(String(value))
    .split(",")
    .map((pem) => pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""));
}

/**
 * Clerk's library checks a session against every key of `CLERK_JWT_KEY` and never asks Clerk for
 * another, so a list with the wrong keys refuses every signed-in request until the next deployment
 * (SAG-350). The keys are read the way the Worker reads them.
 */
describe("the Clerk public keys of every Worker (SAG-350)", () => {
  const configs = [
    ["production", production.vars.CLERK_JWT_KEY],
    ["staging", staging.vars.CLERK_JWT_KEY],
    ["the previews", previews?.vars?.CLERK_JWT_KEY],
  ] as const;

  it.each(configs)("%s: every entry is an RSA public key", (_name, value) => {
    const pems = normalizeJwtKey(String(value)).split(",");
    expect(pems.length).toBeGreaterThan(0);
    for (const pem of pems) {
      expect(pem).toMatch(
        /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/,
      );
      const key = createPublicKey(pem);
      expect(key.asymmetricKeyType).toBe("rsa");
      expect(key.asymmetricKeyDetails?.modulusLength).toBeGreaterThanOrEqual(
        2048,
      );
    }
    expect(new Set(signingKeys(value)).size).toBe(pems.length);
  });

  it("gives the previews the keys of staging: both use the development instance", () => {
    expect(signingKeys(previews?.vars?.CLERK_JWT_KEY)).toEqual(
      signingKeys(staging.vars.CLERK_JWT_KEY),
    );
  });
});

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
    for (const key of signingKeys(staging.vars.CLERK_JWT_KEY)) {
      expect(signingKeys(production.vars.CLERK_JWT_KEY)).not.toContain(key);
    }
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
