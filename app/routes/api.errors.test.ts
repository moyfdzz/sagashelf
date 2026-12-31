import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/api.errors";
import { action, loader } from "./api.errors";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn<() => boolean>(() => true),
  limiter: {
    limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(
      async () => ({ success: true }),
    ),
  },
  captureEvent: vi.fn(),
}));
vi.mock("@sentry/cloudflare", () => ({
  isEnabled: () => mocks.enabled(),
  captureEvent: mocks.captureEvent,
  captureException: vi.fn(),
}));
vi.mock("~server/runtime-env", () => ({
  getErrorsLimiter: () => mocks.limiter,
}));

const browser =
  "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";

beforeEach(() => {
  mocks.enabled.mockReset().mockReturnValue(true);
  mocks.limiter.limit.mockClear();
  mocks.limiter.limit.mockResolvedValue({ success: true });
  mocks.captureEvent.mockClear();
});

function send(
  body: string,
  headers: Record<string, string> = {},
  method = "POST",
): Promise<Response> {
  const request = new Request("http://localhost/api/errors", {
    method,
    headers: {
      Origin: "http://localhost",
      "User-Agent": browser,
      "CF-Connecting-IP": "203.0.113.7",
      ...headers,
    },
    body,
  });
  return action({ request } as Route.ActionArgs) as Promise<Response>;
}

const report = JSON.stringify({
  kind: "window",
  name: "TypeError",
  path: "/u/:username",
  frames: [{ file: "/assets/root-abc.js", fn: "onClick", line: 1, col: 200 }],
});

describe("POST /api/errors", () => {
  it("sends a report on to Sentry and answers with nothing", async () => {
    const response = await send(report);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.captureEvent).toHaveBeenCalledTimes(1);
    expect(mocks.captureEvent.mock.calls[0]?.[0]).toMatchObject({
      tags: { source: "browser", path: "/u/:username", kind: "window" },
    });
    expect(mocks.limiter.limit).toHaveBeenCalledWith({
      key: "errors:203.0.113.7",
    });
  });

  it("sends nothing where the deployment has no Sentry", async () => {
    mocks.enabled.mockReturnValue(false);
    expect((await send(report)).status).toBe(204);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it.each([
    ["Global Privacy Control", { "Sec-GPC": "1" }],
    ["Do Not Track", { DNT: "1" }],
    ["a robot", { "User-Agent": "Googlebot/2.1" }],
    ["a headless browser", { "User-Agent": `${browser} HeadlessChrome` }],
  ])("sends nothing for %s", async (_, headers) => {
    expect((await send(report, headers)).status).toBe(204);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it("refuses a request with no Origin, which is not a page of this site", async () => {
    const request = new Request("http://localhost/api/errors", {
      method: "POST",
      headers: { "User-Agent": browser, "CF-Connecting-IP": "203.0.113.7" },
      body: report,
    });
    const response = (await action({
      request,
    } as Route.ActionArgs)) as Response;
    expect(response.status).toBe(403);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it("refuses a page of another site", async () => {
    const response = await send(report, { Origin: "https://evil.test" });
    expect(response.status).toBe(403);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it("refuses a report bigger than the limit", async () => {
    const response = await send(report.padEnd(5000, " "));
    expect(response.status).toBe(413);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it("answers the limit's 429 over the rate limit", async () => {
    mocks.limiter.limit.mockResolvedValue({ success: false });
    expect((await send(report)).status).toBe(429);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it.each([
    ["text that is not JSON", "not json"],
    [
      "a report with its message",
      JSON.stringify({ ...JSON.parse(report), message: "ana" }),
    ],
    [
      "a frame of another site",
      JSON.stringify({
        ...JSON.parse(report),
        frames: [{ file: "https://x.test/root-abc.js", line: 1, col: 1 }],
      }),
    ],
  ])("refuses %s", async (_, body) => {
    expect((await send(body)).status).toBe(400);
    expect(mocks.captureEvent).not.toHaveBeenCalled();
  });

  it("answers a method that is not POST with a 405", async () => {
    const response = await send(report, {}, "PUT");
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("GET /api/errors", () => {
  it("answers a 405 and sends nothing", () => {
    const response = loader();
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});
