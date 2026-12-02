import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/library.favorites.order";
import { action, loader } from "./library.favorites.order";
import { resources } from "~/locales";
import { pinnedFavoritesLimit } from "~server/library/values";

/** The page that orders the pinned favorites (SAG-275): what it reads and what its forms do. */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  listPinnedFavorites: vi.fn(),
  moveFavorite: vi.fn(),
  unpinFavorite: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/db/favorite-places", () => ({
  listPinnedFavorites: mocks.listPinnedFavorites,
  moveFavorite: mocks.moveFavorite,
  unpinFavorite: mocks.unpinFavorite,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getWriteLimiter: () => ({ limit: mocks.limit }),
  getClerkKeys: () => ({
    publishableKey: "publishable-key-for-tests",
    secretKey: "secret-for-tests",
  }),
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
  getLocale: () => "en",
}));

const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const url = "https://sagashelf.app/library/favorites/order";

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user-1" });
  mocks.listPinnedFavorites.mockReset().mockResolvedValue([]);
  mocks.moveFavorite.mockReset().mockResolvedValue("saved");
  mocks.unpinFavorite.mockReset().mockResolvedValue("saved");
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

const load = (search = "") =>
  loader({
    request: new Request(`${url}${search}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs) as unknown as Promise<{
    notice: string | null;
    limit: number;
    pinned: { mediaId: string; href: string | null; type: string | null }[];
  }>;

function send(
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return action({
    request: new Request(url, {
      method: "POST",
      headers: { Origin: "https://sagashelf.app", ...headers },
      body: new URLSearchParams(fields),
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs);
}

async function answerOf(promise: Promise<unknown>) {
  try {
    const result = await promise;
    if (result instanceof Response) {
      return {
        status: result.status,
        location: result.headers.get("Location"),
      };
    }
    return {
      status: (result as { init?: { status: number } }).init?.status ?? 200,
      location: null,
    };
  } catch (thrown) {
    return {
      status:
        (thrown as { init?: { status: number } }).init?.status ??
        (thrown as Response).status,
      location: null,
    };
  }
}

describe("the loader", () => {
  it("reads the pinned favorites of the person of the session, each linked to its entry", async () => {
    mocks.listPinnedFavorites.mockResolvedValue([
      { mediaId, hidden: false, title: "Uno", type: "movie", year: 2001 },
      {
        mediaId: "m-2",
        hidden: false,
        title: "Mine",
        type: "custom",
        year: null,
      },
      { mediaId: "m-3", hidden: true },
    ]);

    const page = await load();

    expect(mocks.listPinnedFavorites).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      "en",
    );
    expect(page.limit).toBe(12);
    expect(page.pinned.map((item) => item.href)).toEqual([
      `/library/${mediaId}`,
      "/library/m-2",
      null,
    ]);
    // A title the person made for themselves has no kind to show.
    expect(page.pinned[1]?.type).toBeNull();
    // A hidden adult title keeps its row and its id for the buttons, and nothing else.
    expect(page.pinned[2]).toEqual({
      mediaId: "m-3",
      title: null,
      type: null,
      year: null,
      href: null,
    });
  });

  it.each([
    ["?notice=moved", "moved"],
    ["?notice=conflict", "conflict"],
    ["?notice=gone", "gone"],
    ["?notice=<script>", null],
    ["", null],
  ])("reads the notice %j as %j", async (search, notice) => {
    expect((await load(search)).notice).toBe(notice);
  });

  it("asks for a session", async () => {
    mocks.requireUser.mockRejectedValue(
      new Response(null, { status: 302, headers: { Location: "/sign-in" } }),
    );

    expect((await answerOf(load())).status).toBe(302);
    expect(mocks.listPinnedFavorites).not.toHaveBeenCalled();
  });
});

describe("the action", () => {
  it.each(["up", "down"] as const)(
    "moves a favorite %s for the person of the session, and comes back to the page",
    async (direction) => {
      const answer = await answerOf(
        send({ intent: "move", mediaId, direction }),
      );

      expect(mocks.moveFavorite).toHaveBeenCalledWith(
        { fake: "database" },
        "user-1",
        mediaId,
        direction,
      );
      expect(answer).toEqual({
        status: 303,
        location: "/library/favorites/order?notice=moved",
      });
    },
  );

  it("unpins a favorite", async () => {
    const answer = await answerOf(send({ intent: "unpin", mediaId }));

    expect(mocks.unpinFavorite).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      mediaId,
    );
    expect(answer.location).toBe("/library/favorites/order?notice=unpinned");
  });

  it("says when another change of the places ran at the same moment", async () => {
    mocks.moveFavorite.mockResolvedValue("conflict");

    const answer = await answerOf(
      send({ intent: "move", mediaId, direction: "up" }),
    );

    expect(answer.location).toBe("/library/favorites/order?notice=conflict");
  });

  it.each([
    ["unpin", { intent: "unpin", mediaId }],
    ["move", { intent: "move", mediaId, direction: "down" }],
  ])(
    "says nothing was saved for a favorite that is no longer pinned (%s from an old page)",
    async (_name, fields) => {
      mocks.unpinFavorite.mockResolvedValue("missing");
      mocks.moveFavorite.mockResolvedValue("missing");

      const answer = await answerOf(send(fields));

      expect(answer).toEqual({
        status: 303,
        location: "/library/favorites/order?notice=gone",
      });
    },
  );

  it.each([
    ["no intent", { mediaId }],
    ["an id that is not one", { intent: "unpin", mediaId: "1 OR 1=1" }],
    [
      "a direction it does not know",
      { intent: "move", mediaId, direction: "top" },
    ],
    [
      "the person in the form",
      { intent: "unpin", mediaId, userId: "someone-else" },
    ],
    [
      "a place in the form",
      { intent: "move", mediaId, direction: "up", place: "0" },
    ],
  ])("refuses %s and changes nothing", async (_name, fields) => {
    expect((await answerOf(send(fields))).status).toBe(400);
    expect(mocks.moveFavorite).not.toHaveBeenCalled();
    expect(mocks.unpinFavorite).not.toHaveBeenCalled();
  });

  it("is refused from another site, over the limit and without a session", async () => {
    const fields = { intent: "unpin", mediaId };
    expect(
      (await answerOf(send(fields, { Origin: "https://evil.example" }))).status,
    ).toBe(403);

    mocks.limit.mockResolvedValue({ success: false });
    expect((await answerOf(send(fields))).status).toBe(429);
    mocks.limit.mockResolvedValue({ success: true });

    mocks.requireUser.mockRejectedValue(
      new Response(null, { status: 302, headers: { Location: "/sign-in" } }),
    );
    expect((await answerOf(send(fields))).status).toBe(302);
    expect(mocks.unpinFavorite).not.toHaveBeenCalled();
  });
});

describe("the text that refuses a thirteenth pin", () => {
  it.each(["es", "en"] as const)("names the limit of the code (%s)", (lang) => {
    expect(resources[lang].translation.library.errors.pins_full).toContain(
      ` ${pinnedFavoritesLimit} `,
    );
  });
});
