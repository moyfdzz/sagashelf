import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/api.locale";
import { action, loader } from "./api.locale";
import { localeCookie } from "~/middleware/i18next";

// The real binding only exists inside the Worker runtime.
const limiter = vi.hoisted(() => ({
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(
    async () => ({ success: true }),
  ),
}));
const account = vi.hoisted(() => ({
  db: { name: "the database" },
  getOptionalUserQuietly: vi.fn(),
  setLocale: vi.fn(),
  logUnhandled: vi.fn(),
}));
vi.mock("~server/runtime-env", () => ({
  getWriteLimiter: () => limiter,
  getDb: async () => account.db,
}));
vi.mock("~server/auth/require", () => ({
  getOptionalUserQuietly: account.getOptionalUserQuietly,
}));
vi.mock("~server/db/profile", () => ({ setLocale: account.setLocale }));
vi.mock("~server/http/error-log", () => ({
  logUnhandled: account.logUnhandled,
}));

beforeEach(() => {
  limiter.limit.mockClear();
  limiter.limit.mockResolvedValue({ success: true });
  account.getOptionalUserQuietly.mockReset().mockResolvedValue(null);
  account.setLocale.mockReset().mockResolvedValue(true);
  account.logUnhandled.mockReset();
});

function post(fields: Record<string, string>, origin = "http://localhost") {
  const request = new Request("http://localhost/api/locale", {
    method: "POST",
    headers: { Origin: origin },
    body: new URLSearchParams(fields),
  });
  return action({ request } as Route.ActionArgs) as Promise<Response>;
}

describe("POST /api/locale", () => {
  it("saves the language in a cookie and goes back to the page", async () => {
    const response = await post({ locale: "en", redirectTo: "/some/page?x=1" });

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/some/page?x=1");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(await localeCookie.parse(cookie)).toBe("en");
  });

  it("rejects a body that is too large before reading it", async () => {
    const request = new Request("http://localhost/api/locale", {
      method: "POST",
      headers: { Origin: "http://localhost", "Content-Length": "100000" },
      body: new URLSearchParams({ locale: "en" }),
    });

    const response = (await action({
      request,
    } as Route.ActionArgs)) as Response;

    expect(response.status).toBe(413);
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it("rejects a language that is not supported", async () => {
    const response = await post({ locale: "fr", redirectTo: "/" });

    expect(response.status).toBe(400);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });

  it("rejects a field that the language switch never sends (SAG-292)", async () => {
    const response = await post({ locale: "en", redirectTo: "/", theme: "x" });

    expect(response.status).toBe(400);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });

  it("rejects requests that come from another site", async () => {
    const response = await post(
      { locale: "en", redirectTo: "/" },
      "https://evil.example",
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it("answers 429 and saves nothing when the caller is over the limit", async () => {
    limiter.limit.mockResolvedValue({ success: false });

    const response = await post({ locale: "en", redirectTo: "/" });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });

  it.each([
    ["//evil.example"],
    ["https://evil.example"],
    ["/\\evil.example"],
    ["evil.example"],
    ["/\t/evil.example"],
    ["/\n/evil.example"],
    ["/some/page\0"],
  ])("never redirects outside the site (%s)", async (redirectTo) => {
    const response = await post({ locale: "es", redirectTo });

    expect(response.headers.get("Location")).toBe("/");
  });

  it("answers with a redirect, not an error, for letters outside ASCII", async () => {
    const response = await post({ locale: "es", redirectTo: "/buscar?q=進撃" });

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "/buscar?q=%E9%80%B2%E6%92%83",
    );
  });

  it("goes home when no page is given", async () => {
    const response = await post({ locale: "es" });

    // The strict form still takes a body without the page.
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(await localeCookie.parse(cookie)).toBe("es");
  });
});

describe("the language of the account (SAG-215)", () => {
  it("saves it for a signed-in person, and still sets the cookie", async () => {
    account.getOptionalUserQuietly.mockResolvedValue({ id: "user-1" });

    const response = await post({ locale: "en", redirectTo: "/library" });

    expect(account.setLocale).toHaveBeenCalledExactlyOnceWith(
      account.db,
      "user-1",
      "en",
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/library");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(await localeCookie.parse(cookie)).toBe("en");
  });

  it("writes nothing for a visitor, or for a suspended person read as one", async () => {
    const response = await post({ locale: "en", redirectTo: "/" });

    expect(account.getOptionalUserQuietly).toHaveBeenCalledOnce();
    expect(account.setLocale).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
  });

  it.each([
    [
      "the session",
      () => account.getOptionalUserQuietly.mockRejectedValue(new Error("down")),
    ],
    [
      "the database",
      () => {
        account.getOptionalUserQuietly.mockResolvedValue({ id: "user-1" });
        account.setLocale.mockRejectedValue(new Error("down"));
      },
    ],
  ])(
    "still changes the page's language when %s fails, and logs it",
    async (_, fail) => {
      fail();

      const response = await post({ locale: "en", redirectTo: "/" });

      expect(response.status).toBe(303);
      const cookie = response.headers.get("Set-Cookie") ?? "";
      expect(await localeCookie.parse(cookie)).toBe("en");
      expect(account.logUnhandled).toHaveBeenCalledOnce();
    },
  );

  it("reads no session for a refused request", async () => {
    await post({ locale: "fr", redirectTo: "/" });
    await post({ locale: "en", redirectTo: "/" }, "https://evil.example");
    limiter.limit.mockResolvedValue({ success: false });
    await post({ locale: "en", redirectTo: "/" });

    expect(account.getOptionalUserQuietly).not.toHaveBeenCalled();
    expect(account.setLocale).not.toHaveBeenCalled();
  });
});

describe("GET /api/locale", () => {
  it("goes home", () => {
    expect(loader().headers.get("Location")).toBe("/");
  });
});
