import { beforeEach, describe, expect, it, vi } from "vitest";

import { maxListsFormBytes } from "~server/lists/values";
import { contentLengthOf, emoji } from "~server/testing/form-size";
import type { Route } from "./+types/lists.new";
import { action, headers, loader, meta } from "./lists.new";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  keys: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  countOwnLists: vi.fn(),
  createList: vi.fn(),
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
vi.mock("~server/db/lists", () => ({
  countOwnLists: mocks.countOwnLists,
  createList: mocks.createList,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };
const listId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.keys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.countOwnLists.mockReset().mockResolvedValue(3);
  mocks.createList
    .mockReset()
    .mockResolvedValue({ outcome: "created", id: listId });
});

const load = () =>
  loader({
    request: new Request("http://localhost/lists/new"),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

function submit(
  fields: Record<string, string>,
  requestHeaders: Record<string, string> = {},
) {
  const request = new Request("http://localhost/lists/new", {
    method: "POST",
    headers: { Origin: "http://localhost", ...requestHeaders },
    body: new URLSearchParams(fields),
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

type Answer = {
  data: { error?: string; values?: Record<string, string> };
  init?: { status?: number; headers?: Record<string, string> };
};
const answer = (value: unknown) => value as Answer;

const form = (overrides: Record<string, string> = {}) => ({
  intent: "create",
  title: "Best sci-fi",
  description: "Space and time",
  visibility: "friends",
  ...overrides,
});

describe("the page that makes a list (SAG-113)", () => {
  describe("loader", () => {
    it("counts the lists of the person of the session, and nobody else's", async () => {
      await load();

      expect(mocks.countOwnLists).toHaveBeenCalledWith(db, "user-from-session");
    });

    it("gives the page the limits and the levels, and the form while there is room", async () => {
      mocks.countOwnLists.mockResolvedValue(49);

      const result = await load();

      expect(result.atLimit).toBe(false);
      expect(result).toMatchObject({
        maxLists: 50,
        maxTitle: 100,
        maxDescription: 500,
        levels: ["public", "friends", "private"],
      });
    });

    it("says when the person is at the limit, so the page does not draw the form", async () => {
      mocks.countOwnLists.mockResolvedValue(50);

      expect((await load()).atLimit).toBe(true);
    });

    it("sends a visitor to sign in and reads nothing", async () => {
      const redirect = new Response(null, { status: 302 });
      mocks.requireUser.mockRejectedValue(redirect);

      await expect(load()).rejects.toBe(redirect);
      expect(mocks.countOwnLists).not.toHaveBeenCalled();
    });

    it("refuses a deployment without Clerk keys", async () => {
      mocks.keys.mockReturnValue(null);

      await expect(load()).rejects.toMatchObject({
        data: { error: "auth_not_configured" },
      });
    });

    it("is private and not indexed", () => {
      const merged = headers({
        loaderHeaders: new Headers({ "Cache-Control": "public, max-age=60" }),
        actionHeaders: new Headers(),
      } as unknown as Route.HeadersArgs);

      expect(merged.get("Cache-Control")).toBe("private, no-store");
      expect(meta({ loaderData: { title: "T" } } as never)).toContainEqual({
        name: "robots",
        content: "noindex, nofollow",
      });
    });
  });

  describe("POST: what stops a request before it does anything", () => {
    it("takes the costliest form a browser can send, with its size in the header (SAG-175, SAG-299)", async () => {
      const texts = { title: emoji(100), description: emoji(500) };
      const fields = form(texts);

      await submit(fields, contentLengthOf(fields));

      expect(mocks.createList).toHaveBeenCalledWith(
        db,
        "user-from-session",
        expect.objectContaining(texts),
      );
    });

    it("gives a refused description back with each new line as one character (SAG-175)", async () => {
      const result = answer(
        await submit(form({ title: "", description: "one\r\ntwo" })),
      );

      expect(result.data.values?.description).toBe("one\ntwo");
    });

    it("refuses a body that is too big, without reading who sent it", async () => {
      const result = answer(
        await submit(form(), {
          "Content-Length": String(maxListsFormBytes + 1),
        }),
      );

      expect(result.init?.status).toBe(413);
      expect(mocks.requireUser).not.toHaveBeenCalled();
      expect(mocks.createList).not.toHaveBeenCalled();
    });

    it("refuses a form sent from another site", async () => {
      const result = answer(
        await submit(form(), { Origin: "https://evil.example" }),
      );

      expect(result.init?.status).toBe(403);
      expect(mocks.createList).not.toHaveBeenCalled();
    });

    it("sends a visitor to sign in", async () => {
      const redirect = new Response(null, { status: 302 });
      mocks.requireUser.mockRejectedValue(redirect);

      await expect(submit(form())).rejects.toBe(redirect);
      expect(mocks.createList).not.toHaveBeenCalled();
    });

    it("is limited per person, and a limited request does nothing", async () => {
      mocks.limit.mockResolvedValue({ success: false });

      const result = (await submit(form())) as Response;

      expect(result.status).toBe(429);
      expect(mocks.limit).toHaveBeenCalledWith({
        key: expect.stringContaining("lists:user-from-session"),
      });
      expect(mocks.createList).not.toHaveBeenCalled();
    });

    // The page does not stop a text over the length, and a refusal over the size gives nothing back:
    // the size leaves room for more, so the texts come back with their own error (SAG-299).
    it("gives back texts a tenth over the length in emoji, sent as a browser does", async () => {
      const texts = { title: emoji(110), description: emoji(550) };
      const fields = form(texts);

      const result = answer(await submit(fields, contentLengthOf(fields)));

      expect(result.init?.status).toBe(400);
      expect(result.data.values).toMatchObject(texts);
      expect(mocks.createList).not.toHaveBeenCalled();
    });

    // The field that failed is named, so the page marks it and not the other one (SAG-319).
    it.each<[string, Record<string, string>, string]>([
      ["no title", { title: "" }, "invalid_title"],
      ["a title of only spaces", { title: "   " }, "invalid_title"],
      [
        "a title over 100 characters",
        { title: "a".repeat(101) },
        "invalid_title",
      ],
      [
        "a description over 500 characters",
        { description: "a".repeat(501) },
        "invalid_description",
      ],
      [
        "a description of 501 emoji",
        { description: "😀".repeat(501) },
        "invalid_description",
      ],
      [
        "a title and a description that both fail (the name is named)",
        { title: "", description: "a".repeat(501) },
        "invalid_title",
      ],
      [
        "a visibility that does not exist",
        { visibility: "everyone" },
        "invalid_request",
      ],
      [
        "a visibility that does not exist next to a bad description",
        { visibility: "everyone", description: "a".repeat(501) },
        "invalid_request",
      ],
      ["an intent that does not exist", { intent: "save" }, "invalid_request"],
      [
        "a field the form does not have",
        { ownerId: "someone-else" },
        "invalid_request",
      ],
    ])(
      "refuses %s, and keeps what was written",
      async (_name, overrides, error) => {
        const result = answer(await submit(form(overrides)));

        expect(result.init?.status).toBe(400);
        expect(result.data.error).toBe(error);
        expect(result.data.values).toMatchObject({
          title: overrides.title ?? "Best sci-fi",
        });
        expect(mocks.createList).not.toHaveBeenCalled();
      },
    );
  });

  describe("POST: creating a list", () => {
    it("creates it for the person of the session, with the text trimmed, and goes to its page", async () => {
      const result = (await submit(
        form({ title: "  Best sci-fi  ", description: "  Space  " }),
      )) as Response;

      expect(mocks.createList).toHaveBeenCalledWith(db, "user-from-session", {
        title: "Best sci-fi",
        description: "Space",
        visibility: "friends",
      });
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        `/lists/${listId}?notice=created`,
      );
    });

    it("stores an empty description as none", async () => {
      await submit(form({ description: "   " }));

      expect(mocks.createList).toHaveBeenCalledWith(
        db,
        "user-from-session",
        expect.objectContaining({ description: null }),
      );
    });

    it("counts a character as the database does, so 100 emoji are a valid title", async () => {
      await submit(form({ title: "🎬".repeat(100) }));

      expect(mocks.createList).toHaveBeenCalledTimes(1);
    });

    it("never takes the owner from the form", async () => {
      await submit(form({ ownerId: "someone-else" }));

      expect(mocks.createList).not.toHaveBeenCalled();
    });

    it.each(["duplicate", "limit"])(
      "answers %s with a 409 and what was written",
      async (outcome) => {
        mocks.createList.mockResolvedValue({ outcome });

        const result = answer(await submit(form()));

        expect(result.init?.status).toBe(409);
        expect(result.data).toEqual({
          error: outcome,
          values: {
            title: "Best sci-fi",
            description: "Space and time",
            visibility: "friends",
          },
        });
      },
    );
  });
});
