import { afterEach, describe, expect, it, vi } from "vitest";

import { ProviderError } from "../providers/http";
import { logLookupFailure } from "./lookup-failure";

const logged = (error: unknown) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  logLookupFailure("volumes.failed", 75336092483, error);
  expect(log).toHaveBeenCalledTimes(1);
  return JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logLookupFailure (SAG-348)", () => {
  it("says the status a provider refused with", () => {
    expect(logged(new ProviderError("mangaupdates", "http", 403))).toEqual({
      event: "volumes.failed",
      id: 75336092483,
      reason: "http_4xx",
      status: 403,
    });
  });

  it("adds what the provider said when the client kept it (SAG-349)", () => {
    const refusal = {
      body: "<!DOCTYPE html> <title>Just a moment...</title>",
      server: "cloudflare",
      mitigated: "challenge",
      ray: true,
    };

    expect(
      logged(new ProviderError("mangaupdates", "http", 403, refusal)),
    ).toEqual({
      event: "volumes.failed",
      id: 75336092483,
      reason: "http_4xx",
      status: 403,
      refusal,
    });
  });

  it.each([
    ["timeout", "timeout"],
    ["network", "network"],
    ["invalid", "invalid"],
  ] as const)("names a %s of the client with no status", (kind, reason) => {
    expect(logged(new ProviderError("mangaupdates", kind))).toEqual({
      event: "volumes.failed",
      id: 75336092483,
      reason,
    });
  });

  it("names an error that is not the client's, and never its message", () => {
    const line = logged(new TypeError("https://example.test/?key=not-a-key"));

    expect(line).toEqual({
      event: "volumes.failed",
      id: 75336092483,
      reason: "network",
      error: "TypeError",
    });
  });

  it("does not fail on a value that is not an error", () => {
    expect(logged("boom")).toMatchObject({
      reason: "network",
      error: "unknown",
    });
  });
});
