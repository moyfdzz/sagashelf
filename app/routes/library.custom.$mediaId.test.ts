import { beforeEach, describe, expect, it, vi } from "vitest";

import { maxCustomFormBytes } from "~server/custom/schema";
import { contentLengthOf, emoji } from "~server/testing/form-size";
import type { Route } from "./+types/library.custom.$mediaId";
import { action, headers, loader } from "./library.custom.$mediaId";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  keys: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  getOwnCustomEntry: vi.fn(),
  updateCustomEntry: vi.fn(),
  deleteCustomEntry: vi.fn(),
  createCustomEntry: vi.fn(),
  trackCustomEntry: vi.fn(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getClerkKeys: mocks.keys,
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (
    args: unknown,
    handler: (args: unknown) => unknown,
  ) => ({ ...(handler(args) as object), __clerk_ssr_state: "state" }),
}));
vi.mock("~server/db/custom-entries", () => ({
  getOwnCustomEntry: mocks.getOwnCustomEntry,
  updateCustomEntry: mocks.updateCustomEntry,
  deleteCustomEntry: mocks.deleteCustomEntry,
  createCustomEntry: mocks.createCustomEntry,
  trackCustomEntry: mocks.trackCustomEntry,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };
const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const page = `http://localhost/library/custom/${mediaId}`;

const stored = {
  mediaId,
  title: "My zine",
  kind: "series",
  year: null,
  parts: 12,
  state: "approved",
  inLibrary: true,
  lists: 0,
  updatedAt: new Date("2026-11-20T10:00:00Z"),
};

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.keys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.getOwnCustomEntry.mockReset().mockResolvedValue(stored);
  mocks.updateCustomEntry.mockReset().mockResolvedValue("saved");
  mocks.deleteCustomEntry.mockReset().mockResolvedValue(true);
  mocks.trackCustomEntry.mockReset().mockResolvedValue(true);
});

const load = (search = "", id = mediaId) =>
  loader({
    request: new Request(`http://localhost/library/custom/${id}${search}`),
    params: { mediaId: id },
    context: {},
  } as unknown as Route.LoaderArgs);

function submit(
  fields: Record<string, string>,
  requestHeaders: Record<string, string> = {},
  id = mediaId,
) {
  const request = new Request(page, {
    method: "POST",
    headers: { Origin: "http://localhost", ...requestHeaders },
    body: new URLSearchParams(fields),
  });
  return action({
    request,
    params: { mediaId: id },
    context: {},
  } as unknown as Route.ActionArgs);
}

const saveForm = (overrides: Record<string, string> = {}) => ({
  intent: "save",
  title: "My zine",
  kind: "series",
  year: "",
  parts: "12",
  suggest: "on",
  ...overrides,
});

const location = (result: unknown) =>
  (result as Response).headers.get("Location");

describe("the page that changes a custom title (SAG-19)", () => {
  describe("loader", () => {
    it("reads the title of the person of the session, as the form shows it", async () => {
      const result = await load();

      expect(mocks.getOwnCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        mediaId,
      );
      expect(result.entry).toEqual({
        mediaId,
        state: "approved",
        inLibrary: true,
        values: {
          title: "My zine",
          kind: "series",
          year: "",
          parts: "12",
          suggest: true,
        },
      });
      expect(result.confirming).toBe(false);
    });

    it.each([
      ["private", false],
      ["rejected", false],
      ["pending", true],
    ])("ticks the box of a %s title: %s", async (state, ticked) => {
      mocks.getOwnCustomEntry.mockResolvedValue({ ...stored, state });

      expect((await load()).entry.values.suggest).toBe(ticked);
    });

    it("answers the same 404 for somebody else's title, none at all, and an id that is not one", async () => {
      mocks.getOwnCustomEntry.mockResolvedValue(null);
      await expect(load()).rejects.toMatchObject({ init: { status: 404 } });
      await expect(load("", "not-an-id")).rejects.toMatchObject({
        init: { status: 404 },
      });
    });

    it("asks to confirm a delete only when the address says so", async () => {
      expect((await load("?confirm=delete")).confirming).toBe(true);
      expect((await load("?confirm=other")).confirming).toBe(false);
    });

    it("is private", () => {
      const merged = headers({
        loaderHeaders: new Headers({ "Cache-Control": "public, max-age=60" }),
        actionHeaders: new Headers(),
      } as unknown as Route.HeadersArgs);

      expect(merged.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("POST", () => {
    it("refuses a form sent from another site, and a body that is too big", async () => {
      const foreign = await submit(saveForm(), {
        Origin: "https://evil.example",
      });
      const big = await submit(saveForm(), {
        "Content-Length": String(maxCustomFormBytes + 1),
      });

      expect(foreign).toMatchObject({ init: { status: 403 } });
      expect(big).toMatchObject({ init: { status: 413 } });
      expect(mocks.updateCustomEntry).not.toHaveBeenCalled();
    });

    it("is limited per person", async () => {
      mocks.limit.mockResolvedValue({ success: false });

      expect(((await submit(saveForm())) as Response).status).toBe(429);
      expect(mocks.limit).toHaveBeenCalledWith({
        key: expect.stringContaining("custom:user-from-session"),
      });
      expect(mocks.updateCustomEntry).not.toHaveBeenCalled();
    });

    it("takes the costliest form a browser can send, with its size in the header (SAG-299)", async () => {
      const fields = saveForm({
        title: emoji(200),
        year: "2026",
        parts: "2000",
      });

      await submit(fields, contentLengthOf(fields));

      expect(mocks.updateCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        mediaId,
        expect.objectContaining({ title: emoji(200) }),
      );
    });

    it("saves the fields of the person of the session's title", async () => {
      const result = await submit(saveForm({ year: "2020" }));

      expect(mocks.updateCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        mediaId,
        {
          title: "My zine",
          kind: "series",
          year: 2020,
          parts: 12,
          visibility: "public",
        },
      );
      expect(location(result)).toBe("/library/custom?notice=saved");
    });

    it("answers a title that is not theirs with a 404 and what was written", async () => {
      mocks.updateCustomEntry.mockResolvedValue("missing");

      const result = await submit(saveForm());

      expect(result).toMatchObject({
        data: { error: "not_found", values: { title: "My zine" } },
        init: { status: 404 },
      });
    });

    it("asks before deleting a title that is in the library, and deletes nothing yet", async () => {
      const result = await submit({ intent: "delete" });

      expect(location(result)).toBe(
        `/library/custom/${mediaId}?confirm=delete`,
      );
      expect(mocks.deleteCustomEntry).not.toHaveBeenCalled();
    });

    it("asks before deleting a title that is only in a list", async () => {
      mocks.getOwnCustomEntry.mockResolvedValue({
        ...stored,
        inLibrary: false,
        lists: 2,
      });

      await submit({ intent: "delete" });

      expect(mocks.deleteCustomEntry).not.toHaveBeenCalled();
    });

    it("deletes at once a title that is nowhere, and after the answer one that is", async () => {
      mocks.getOwnCustomEntry.mockResolvedValue({
        ...stored,
        inLibrary: false,
        lists: 0,
      });
      expect(location(await submit({ intent: "delete" }))).toBe(
        "/library/custom?notice=deleted",
      );

      mocks.getOwnCustomEntry.mockResolvedValue(stored);
      expect(
        location(await submit({ intent: "delete", confirmed: "yes" })),
      ).toBe("/library/custom?notice=deleted");
      expect(mocks.deleteCustomEntry).toHaveBeenCalledTimes(2);
      expect(mocks.deleteCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        mediaId,
      );
    });

    it("puts the title of the person of the session back in their library, and goes to its entry", async () => {
      const result = await submit({ intent: "track" });

      expect(mocks.trackCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        mediaId,
      );
      expect(location(result)).toBe(`/library/${mediaId}`);
    });

    it("answers 404 when the title to put back is not theirs", async () => {
      mocks.trackCustomEntry.mockResolvedValue(false);

      expect(await submit({ intent: "track" })).toMatchObject({
        init: { status: 404 },
      });
    });

    it("refuses a delete with fields it does not have", async () => {
      const result = await submit({ intent: "delete", confirmed: "maybe" });

      expect(result).toMatchObject({ init: { status: 400 } });
      expect(mocks.deleteCustomEntry).not.toHaveBeenCalled();
    });
  });
});
