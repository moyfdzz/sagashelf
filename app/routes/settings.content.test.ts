import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/settings.content";
import { action, headers, loader, meta } from "./settings.content";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  keys: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  setAdultContent: vi.fn(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getClerkKeys: mocks.keys,
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
// Clerk adds its own state to what the loader returns; here it only passes the data through.
vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (
    args: unknown,
    handler: (args: unknown) => unknown,
  ) => ({ ...(handler(args) as object), __clerk_ssr_state: "state" }),
}));
vi.mock("~server/db/adult-setting", () => ({
  setAdultContent: mocks.setAdultContent,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.keys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.setAdultContent.mockReset().mockResolvedValue(undefined);
});

const load = () =>
  loader({
    request: new Request("http://localhost/settings/content"),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

function submit(fields: Record<string, string>) {
  const request = new Request("http://localhost/settings/content", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams(fields),
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

type Answer = {
  data: { ok?: boolean; error?: string; on?: boolean };
  init?: { status?: number };
};
const answer = (value: unknown) => value as Answer;

describe("the adult content setting (SAG-70)", () => {
  describe("loader", () => {
    it("says the setting is off when the session row does not say it is on", async () => {
      expect(await load()).toMatchObject({ adultContent: false });
    });

    it("reads the setting from the session row, with no query of its own", async () => {
      mocks.requireUser.mockResolvedValue({ ...session, adultContent: true });

      expect(await load()).toMatchObject({ adultContent: true });
      expect(mocks.getDb).not.toHaveBeenCalled();
    });

    it("is private and not for search engines", () => {
      expect(
        headers({
          loaderHeaders: new Headers(),
          actionHeaders: new Headers(),
          parentHeaders: new Headers(),
          errorHeaders: undefined,
        } as unknown as Parameters<typeof headers>[0]).get("Cache-Control"),
      ).toBe("private, no-store");
      expect(
        meta({ loaderData: { title: "t" } } as unknown as Route.MetaArgs),
      ).toContainEqual({ name: "robots", content: "noindex, nofollow" });
    });
  });

  describe("action", () => {
    it("turns it on for the person of the session once they confirm their age", async () => {
      const result = answer(
        await submit({ intent: "on", ageConfirmed: "yes" }),
      );

      expect(result.data).toEqual({ ok: true, on: true });
      expect(mocks.setAdultContent).toHaveBeenCalledWith(
        db,
        "user-from-session",
        true,
      );
    });

    it("refuses to turn it on without the box that confirms the age, and says why", async () => {
      const result = answer(await submit({ intent: "on" }));

      expect(result.init?.status).toBe(400);
      expect(result.data).toEqual({ ok: false, error: "age_not_confirmed" });
      expect(mocks.setAdultContent).not.toHaveBeenCalled();
    });

    it("refuses a box with another value, as a form that is not this page", async () => {
      const result = answer(await submit({ intent: "on", ageConfirmed: "1" }));

      expect(result.data).toEqual({ ok: false, error: "invalid_request" });
      expect(mocks.setAdultContent).not.toHaveBeenCalled();
    });

    it("turns it off with no confirmation", async () => {
      const result = answer(await submit({ intent: "off" }));

      expect(result.data).toEqual({ ok: true, on: false });
      expect(mocks.setAdultContent).toHaveBeenCalledWith(
        db,
        "user-from-session",
        false,
      );
    });

    it.each([
      [{ intent: "maybe" }],
      [{ intent: "off", userId: "someone-else" }],
      [{}],
    ])("refuses a form that is not this page: %o", async (fields) => {
      const result = answer(await submit(fields));

      expect(result.init?.status).toBe(400);
      expect(mocks.setAdultContent).not.toHaveBeenCalled();
    });
  });
});
