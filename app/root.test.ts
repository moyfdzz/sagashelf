import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isSignedIn: vi.fn(),
  getHeaderState: vi.fn(),
  getAnalyticsEnabled: vi.fn(),
  getErrorReportsEnabled: vi.fn<() => boolean>(() => false),
}));

vi.mock("~server/auth/signed-in", () => ({ isSignedIn: mocks.isSignedIn }));
vi.mock("~server/auth/header-facts", () => ({
  getHeaderState: mocks.getHeaderState,
}));
vi.mock("~server/runtime-env", () => ({
  getAnalyticsEnabled: mocks.getAnalyticsEnabled,
  getErrorReportsEnabled: mocks.getErrorReportsEnabled,
}));
vi.mock("~/middleware/clerk", () => ({ authMiddleware: vi.fn() }));
vi.mock("~/middleware/i18next", () => ({
  i18nextMiddleware: vi.fn(),
  getLocale: () => "es",
}));

import type { Route } from "./+types/root";
import { fallbackTimeZone } from "~/lib/format";
import { fallbackTimeZone as serverFallbackTimeZone } from "~server/account/time-zone";
import { loader, meta, shouldRevalidate } from "./root";

beforeEach(() => {
  mocks.isSignedIn.mockReset().mockResolvedValue(true);
  mocks.getHeaderState
    .mockReset()
    .mockResolvedValue({ isAdmin: false, username: "ana_reads", unread: 0 });
  mocks.getAnalyticsEnabled.mockReset().mockReturnValue(false);
});

const load = async () => {
  const result = await loader({
    request: new Request("https://sagashelf.app/"),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);
  // `data()` wraps the object in a response of the router.
  return (result as unknown as { data: Record<string, unknown> }).data;
};

describe("the loader of the root: what the header needs (SAG-95, SAG-102, SAG-114)", () => {
  it("says an administrator is one, and only that", async () => {
    mocks.getHeaderState.mockResolvedValue({
      isAdmin: true,
      username: "ana_reads",
      unread: 0,
    });

    const root = await load();

    expect(root).toMatchObject({ signedIn: true, isAdmin: true });
    // A yes or no, the username for the link to the profile, the picture and a count: never the
    // role, the id or the email of the person.
    expect(Object.keys(root).sort()).toEqual([
      "analytics",
      "avatarUrl",
      "errorReports",
      "isAdmin",
      "locale",
      "signedIn",
      "theme",
      "timeZone",
      "unread",
      "username",
    ]);
  });

  it("says a person who is not an administrator is not", async () => {
    expect(await load()).toMatchObject({ signedIn: true, isAdmin: false });
  });

  it("carries the username of a person with a session, for the link Perfil of the account menu", async () => {
    expect(await load()).toMatchObject({
      signedIn: true,
      username: "ana_reads",
    });
  });

  it("carries the number of unread notifications of a person with a session", async () => {
    mocks.getHeaderState.mockResolvedValue({
      isAdmin: false,
      username: "ana_reads",
      unread: 4,
    });

    expect(await load()).toMatchObject({ signedIn: true, unread: 4 });
  });

  it("makes ONE read for all three facts, not one for each", async () => {
    await load();

    expect(mocks.getHeaderState).toHaveBeenCalledTimes(1);
  });

  it("does not read anything for a visitor, and says nobody", async () => {
    mocks.isSignedIn.mockResolvedValue(false);
    mocks.getHeaderState.mockResolvedValue({
      isAdmin: true,
      username: "ana_reads",
      unread: 9,
    });

    const root = await load();

    expect(root).toMatchObject({
      signedIn: false,
      isAdmin: false,
      username: null,
      unread: 0,
    });
    expect(mocks.getHeaderState).not.toHaveBeenCalled();
  });
});

describe("the loader of the root: the zone the times are shown in (SAG-281)", () => {
  const header = (timeZone: string | null) => ({
    isAdmin: false,
    username: "ana_reads",
    avatarUrl: null,
    timeZone,
    unread: 0,
  });

  it("carries the zone saved by a person with a session", async () => {
    mocks.getHeaderState.mockResolvedValue(header("Europe/Madrid"));

    expect(await load()).toMatchObject({ timeZone: "Europe/Madrid" });
  });

  it.each([null, "Mars/Olympus"])(
    "carries the fallback when the row says %s",
    async (saved) => {
      mocks.getHeaderState.mockResolvedValue(header(saved));

      expect(await load()).toMatchObject({ timeZone: "America/Mexico_City" });
    },
  );

  it("carries the fallback for a visitor", async () => {
    mocks.isSignedIn.mockResolvedValue(false);

    expect(await load()).toMatchObject({ timeZone: "America/Mexico_City" });
  });

  it("is the same zone the browser falls back to", () => {
    expect(fallbackTimeZone).toBe(serverFallbackTimeZone);
  });
});

describe("the loader of the root: the tracker of the analytics (SAG-24)", () => {
  it("does not load the tracker where the deployment has not switched it on", async () => {
    mocks.getAnalyticsEnabled.mockReturnValue(false);

    expect(await load()).toMatchObject({ analytics: false });
  });

  it("loads it for a person with a session and for a visitor when it is on", async () => {
    mocks.getAnalyticsEnabled.mockReturnValue(true);
    expect(await load()).toMatchObject({ analytics: true });

    mocks.isSignedIn.mockResolvedValue(false);
    expect(await load()).toMatchObject({ analytics: true });
  });

  it("never loads it for an administrator, so the owner is not counted", async () => {
    mocks.getAnalyticsEnabled.mockReturnValue(true);
    mocks.getHeaderState.mockResolvedValue({
      isAdmin: true,
      username: "ana_reads",
      unread: 0,
    });

    expect(await load()).toMatchObject({ analytics: false });
  });
});

describe("the loader of the root: the reports of errors (SAG-260)", () => {
  it("lets the pages report their errors only where the deployment has Sentry", async () => {
    mocks.getErrorReportsEnabled.mockReturnValue(false);
    expect(await load()).toMatchObject({ errorReports: false });

    mocks.getErrorReportsEnabled.mockReturnValue(true);
    expect(await load()).toMatchObject({ errorReports: true });
  });
});

describe("the meta of a page that answered an error (SAG-236)", () => {
  it("asks search engines to leave out a page drawn by the error boundary", () => {
    const error = new Response("Not Found", { status: 404 });

    expect(meta({ error } as unknown as Route.MetaArgs)).toEqual([
      { name: "robots", content: "noindex, nofollow" },
    ]);
  });

  it("adds nothing to a page that answered well", () => {
    expect(meta({ error: undefined } as unknown as Route.MetaArgs)).toEqual([]);
  });
});

describe("asking the root again on a move inside the site (SAG-311)", () => {
  const move = (from: string, to: string, defaultShouldRevalidate = false) =>
    shouldRevalidate({
      currentUrl: new URL(`https://sagashelf.app${from}`),
      nextUrl: new URL(`https://sagashelf.app${to}`),
      defaultShouldRevalidate,
    } as never);

  it("asks again when the language may change: between /es and the bare address, or to a page of the person", () => {
    expect(move("/es/privacy", "/search")).toBe(true);
    expect(move("/search", "/es/privacy")).toBe(true);
    expect(move("/privacy", "/library")).toBe(true);
    expect(move("/privacy", "/es/privacy")).toBe(true);
    expect(move("/es", "/")).toBe(true);
  });

  it("leaves it to the router when the language cannot change", () => {
    expect(move("/es/privacy", "/es/terms")).toBe(false);
    expect(move("/privacy", "/trending")).toBe(false);
    expect(move("/search", "/library")).toBe(false);
    expect(move("/search", "/library", true)).toBe(true);
  });
});
