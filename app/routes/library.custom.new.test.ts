import { beforeEach, describe, expect, it, vi } from "vitest";

import { maxCustomFormBytes } from "~server/custom/schema";
import { contentLengthOf, emoji } from "~server/testing/form-size";
import type { Route } from "./+types/library.custom.new";
import { action, headers, loader, meta } from "./library.custom.new";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  keys: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  countOwnCustomEntries: vi.fn(),
  createCustomEntry: vi.fn(),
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
  countOwnCustomEntries: mocks.countOwnCustomEntries,
  createCustomEntry: mocks.createCustomEntry,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };
const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.keys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.countOwnCustomEntries.mockReset().mockResolvedValue(0);
  mocks.createCustomEntry
    .mockReset()
    .mockResolvedValue({ outcome: "created", mediaId });
});

const load = () =>
  loader({
    request: new Request("http://localhost/library/custom/new"),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

function submit(
  fields: Record<string, string>,
  requestHeaders: Record<string, string> = {},
) {
  const request = new Request("http://localhost/library/custom/new", {
    method: "POST",
    headers: { Origin: "http://localhost", ...requestHeaders },
    body: new URLSearchParams(fields),
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

type Answer = {
  data: { error?: string; values?: Record<string, unknown> };
  init?: { status?: number };
};
const answer = (value: unknown) => value as Answer;

const form = (overrides: Record<string, string> = {}) => ({
  title: "My zine",
  kind: "book",
  year: "2024",
  parts: "40",
  ...overrides,
});

describe("the page that adds a custom title (SAG-19)", () => {
  describe("loader", () => {
    it("counts the titles of the person of the session, and nobody else's", async () => {
      await load();

      expect(mocks.countOwnCustomEntries).toHaveBeenCalledWith(
        db,
        "user-from-session",
      );
    });

    it("gives the page the limits, and the form while there is room", async () => {
      mocks.countOwnCustomEntries.mockResolvedValue(99);

      const result = await load();

      expect(result.atLimit).toBe(false);
      expect(result.limits).toEqual({
        kinds: ["anime", "movie", "series", "book", "manga"],
        maxEntries: 100,
        maxTitle: 200,
        minYear: 1000,
        maxYear: 2200,
        maxParts: 2000,
      });
    });

    it("says when the person is at the limit of 100", async () => {
      mocks.countOwnCustomEntries.mockResolvedValue(100);

      expect((await load()).atLimit).toBe(true);
    });

    it("sends a visitor to sign in and reads nothing", async () => {
      const redirect = new Response(null, { status: 302 });
      mocks.requireUser.mockRejectedValue(redirect);

      await expect(load()).rejects.toBe(redirect);
      expect(mocks.countOwnCustomEntries).not.toHaveBeenCalled();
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
      const fields = form({
        title: emoji(200),
        kind: "series",
        year: "2026",
        parts: "2000",
        suggest: "on",
      });

      await submit(fields, contentLengthOf(fields));

      expect(mocks.createCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        expect.objectContaining({ title: "🎬".repeat(200) }),
      );
    });

    it("refuses a body that is too big, without reading who sent it", async () => {
      const result = answer(
        await submit(form(), {
          "Content-Length": String(maxCustomFormBytes + 1),
        }),
      );

      expect(result.init?.status).toBe(413);
      expect(mocks.requireUser).not.toHaveBeenCalled();
    });

    it("refuses a form sent from another site", async () => {
      const result = answer(
        await submit(form(), { Origin: "https://evil.example" }),
      );

      expect(result.init?.status).toBe(403);
      expect(mocks.createCustomEntry).not.toHaveBeenCalled();
    });

    it("is limited per person, and a limited request does nothing", async () => {
      mocks.limit.mockResolvedValue({ success: false });

      const result = (await submit(form())) as Response;

      expect(result.status).toBe(429);
      expect(mocks.limit).toHaveBeenCalledWith({
        key: expect.stringContaining("custom:user-from-session"),
      });
      expect(mocks.createCustomEntry).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, string>]>([
      ["no title", { title: "" }],
      ["a title of only spaces", { title: "   " }],
      ["a title over 200 characters", { title: "a".repeat(201) }],
      ["the kind custom itself", { kind: "custom" }],
      ["a year with a letter in it (SAG-23)", { year: "2024 x" }],
      ["a year before 1000", { year: "999" }],
      ["a year after 2200", { year: "2201" }],
      ["a year written as a number with an exponent", { year: "2e3" }],
      ["zero parts", { parts: "0" }],
      ["more than 2,000 parts", { parts: "2001" }],
      ["parts with a decimal", { parts: "1.5" }],
      ["a field the form does not have", { ownerId: "someone-else" }],
      ["a visibility the form never sends", { visibility: "public" }],
    ])("refuses %s, and keeps what was written", async (_name, overrides) => {
      const result = answer(await submit(form(overrides)));

      expect(result.init?.status).toBe(400);
      expect(result.data.error).toBe("invalid_request");
      expect(result.data.values).toMatchObject({
        title: overrides.title ?? "My zine",
      });
      expect(mocks.createCustomEntry).not.toHaveBeenCalled();
    });
  });

  describe("POST: adding a title", () => {
    it("adds it for the person of the session, private, with the text trimmed", async () => {
      const result = (await submit(
        form({ title: "  My zine  ", year: " 2024 " }),
      )) as Response;

      expect(mocks.createCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        {
          title: "My zine",
          kind: "book",
          year: 2024,
          parts: 40,
          visibility: "private",
        },
      );
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        "/library/custom?notice=created",
      );
    });

    it("makes a suggested title public, which still waits for a moderator", async () => {
      await submit(form({ suggest: "on" }));

      expect(mocks.createCustomEntry).toHaveBeenCalledWith(
        db,
        "user-from-session",
        expect.objectContaining({ visibility: "public" }),
      );
    });

    it("takes no year and no parts as unknown, and drops the parts of a movie", async () => {
      await submit(form({ year: "", parts: "" }));
      await submit(form({ kind: "movie", parts: "120" }));

      expect(mocks.createCustomEntry.mock.calls.map((call) => call[2])).toEqual(
        [
          expect.objectContaining({ year: null, parts: null }),
          expect.objectContaining({ kind: "movie", parts: null }),
        ],
      );
    });

    it("answers the limit with a 409 and what was written", async () => {
      mocks.createCustomEntry.mockResolvedValue({ outcome: "limit" });

      const result = answer(await submit(form({ suggest: "on" })));

      expect(result.init?.status).toBe(409);
      expect(result.data).toEqual({
        error: "limit",
        values: {
          title: "My zine",
          kind: "book",
          year: "2024",
          parts: "40",
          suggest: true,
        },
      });
    });
  });
});
