import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route as TitleRoute } from "./+types/media.$type.$slug";
import type { Route as SagaRoute } from "./+types/sagas.$slug";
import type { Route as SagasRoute } from "./+types/sagas";
import type { Route as PartRoute } from "./+types/sitemap.$part";
import * as titlePage from "./media.$type.$slug";
import * as sagaPage from "./sagas.$slug";
import * as sagasPage from "./sagas";
import { loader as partLoader } from "./sitemap.$part";
import { loader as indexLoader } from "./sitemap.xml";
import { fakeCache } from "~server/testing/fake-cache";

/**
 * The copy of the public pages at the edge (SAG-355, ADR-091): a second visit with no session opens
 * no database, in both languages, and a session never reads a copy and never leaves one. Only the
 * edges are doubles: who is signed in, the database functions and the Cache API.
 */

const mocks = vi.hoisted(() => ({
  isSignedIn: vi.fn(),
  getOptionalUser: vi.fn(),
  getDb: vi.fn(),
  cache: null as Cache | null,
  locale: "es",
  db: {
    getMediaDetail: vi.fn(),
    getRelatedFormats: vi.fn(),
    getSagasOfMedia: vi.fn(),
    getNextEpisode: vi.fn(),
    readReviews: vi.fn(),
    getOwnReview: vi.fn(),
    getEntry: vi.fn(),
    listsForTitle: vi.fn(),
    getSagaBySlug: vi.fn(),
    getSagaProgress: vi.fn(),
    listSagas: vi.fn(),
    listSitemapTitles: vi.fn(),
    countSitemapTitleFiles: vi.fn(),
  },
}));

vi.mock("~server/auth/signed-in", () => ({ isSignedIn: mocks.isSignedIn }));
vi.mock("~server/auth/require", () => ({
  getOptionalUser: mocks.getOptionalUser,
}));
vi.mock("~server/db/library", () => ({ getEntry: mocks.db.getEntry }));
vi.mock("~server/db/list-items", () => ({
  listsForTitle: mocks.db.listsForTitle,
}));
vi.mock("~server/db/reviews", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readReviews: mocks.db.readReviews,
  getOwnReview: mocks.db.getOwnReview,
}));
vi.mock("~server/db/media-detail", () => ({
  getMediaDetail: mocks.db.getMediaDetail,
}));
vi.mock("~server/db/next-episodes", () => ({
  getNextEpisode: mocks.db.getNextEpisode,
}));
vi.mock("~server/db/sagas", () => ({
  getSagasOfMedia: mocks.db.getSagasOfMedia,
  getSagaBySlug: mocks.db.getSagaBySlug,
  getSagaProgress: mocks.db.getSagaProgress,
  listSagas: mocks.db.listSagas,
}));
vi.mock("~server/db/wikidata-store", () => ({
  getRelatedFormats: mocks.db.getRelatedFormats,
}));
vi.mock("~server/db/sitemap-titles", () => ({
  listSitemapTitles: mocks.db.listSitemapTitles,
  countSitemapTitleFiles: mocks.db.countSitemapTitleFiles,
}));
vi.mock("~server/media/import", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~server/media/import")>()),
  // No provider is asked here: a refresh brings nothing.
  importMedia: async () => null,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getPageCache: () => mocks.cache,
  getMediaProviders: () => [],
  runInBackground: () => undefined,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({
    t: (key: string, options?: { title?: string }) =>
      options?.title ? `${key}:${options.title}` : key,
  }),
  getLocale: () => mocks.locale,
  localeOf: () => mocks.locale,
}));

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

const detail = () => ({
  id,
  type: "series",
  title: "Dark",
  titles: { es: "Dark", en: "Dark" },
  originalTitle: "Dark",
  year: 2017,
  creators: [],
  genres: [],
  synopsis: { es: "Un pueblo y sus secretos.", en: "A town and its secrets." },
  imageUrl: "https://image.tmdb.org/t/p/w500/dark.jpg",
  status: "finished",
  fetchedAt: new Date(),
  provider: "tmdb",
  externalId: "tv/70523",
  seasons: [],
  volumes: null,
  adult: false,
});

const review = () => ({
  id: "review-1",
  activityId: "activity-1",
  body: "Muy buena.",
  spoiler: false,
  level: "public",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  updatedAt: new Date("2026-12-01T10:00:00Z"),
  mine: false,
  removed: false,
  author: { username: "ana", displayName: "Ana", avatarUrl: null },
  score: 9,
  likes: 2,
  liked: false,
});

const saga = () => ({
  id: "saga-1",
  slug: "dark",
  title: "Dark",
  titles: { es: "Dark", en: "Dark" },
  members: [
    {
      qid: "Q1",
      format: "series",
      labels: { en: "Dark" },
      year: 2017,
      position: 0,
      media: null,
      imageUrl: null,
    },
    {
      qid: "Q2",
      format: "book",
      labels: { en: "Dark: the book" },
      year: 2015,
      position: 1,
      media: null,
      imageUrl: null,
    },
  ],
});

/** From here on, anything that reaches the database fails the test: `getDb` and every statement. */
function closeDatabase() {
  const closed = new Error("the database was opened");
  mocks.getDb.mockReset().mockRejectedValue(closed);
  for (const read of Object.values(mocks.db)) {
    read.mockReset().mockRejectedValue(closed);
  }
}

let edge: ReturnType<typeof fakeCache>;

beforeEach(() => {
  edge = fakeCache();
  mocks.cache = edge.cache;
  mocks.locale = "es";
  mocks.isSignedIn.mockReset().mockResolvedValue(false);
  mocks.getOptionalUser.mockReset().mockResolvedValue(null);
  mocks.getDb.mockReset().mockResolvedValue({ fake: "database" });
  mocks.db.getMediaDetail.mockReset().mockResolvedValue(detail());
  mocks.db.getRelatedFormats.mockReset().mockResolvedValue([]);
  mocks.db.getSagasOfMedia.mockReset().mockResolvedValue([]);
  mocks.db.getNextEpisode.mockReset().mockResolvedValue(null);
  mocks.db.readReviews
    .mockReset()
    .mockResolvedValue({ reviews: [], more: false });
  mocks.db.getOwnReview.mockReset().mockResolvedValue(null);
  mocks.db.getEntry.mockReset().mockResolvedValue(null);
  mocks.db.listsForTitle.mockReset().mockResolvedValue([]);
  mocks.db.getSagaBySlug.mockReset().mockResolvedValue(saga());
  mocks.db.getSagaProgress.mockReset().mockResolvedValue(new Map());
  mocks.db.listSagas.mockReset().mockResolvedValue([
    {
      slug: "dark",
      title: "Dark",
      titles: { es: "Dark", en: "Dark" },
      works: 2,
      formats: ["series"],
    },
  ]);
  mocks.db.listSitemapTitles
    .mockReset()
    .mockResolvedValue([
      { id, type: "series", titles: { en: "Dark", es: "Dark" } },
    ]);
  mocks.db.countSitemapTitleFiles.mockReset().mockResolvedValue(1);
});

const prefix = () => (mocks.locale === "es" ? "/es" : "");

async function title(search = "", suffix = "") {
  const page = await titlePage.loader({
    params: { type: "series", slug: `dark-${id}` },
    request: new Request(
      `https://sagashelf.app${prefix()}/media/series/dark-${id}${suffix}${search}`,
    ),
    context: {},
  } as unknown as TitleRoute.LoaderArgs);
  // The address of these tests is the right one, so the loader never sends it elsewhere.
  if (page instanceof Response) throw new Error("the loader redirected");
  return page;
}

const sagaOf = (search = "") =>
  sagaPage.loader({
    params: { slug: "dark" },
    request: new Request(
      `https://sagashelf.app${prefix()}/sagas/dark${search}`,
    ),
    context: {},
  } as unknown as SagaRoute.LoaderArgs);

const sagas = (search = "") =>
  sagasPage.loader({
    params: {},
    request: new Request(`https://sagashelf.app${prefix()}/sagas${search}`),
    context: {},
  } as unknown as SagasRoute.LoaderArgs);

const part = (name: string) =>
  partLoader({ params: { part: name } } as unknown as PartRoute.LoaderArgs);

/** The lifetimes of the copies kept so far, in seconds, from their `Cache-Control`. */
const lifetimes = () =>
  [...edge.store.values()].map((response) =>
    response.headers.get("Cache-Control"),
  );

async function thrownStatus(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return (thrown as { init?: { status: number } }).init?.status;
  }
  return undefined;
}

describe.each(["es", "en"])(
  "a second visit with no session, in %s",
  (locale) => {
    beforeEach(() => {
      mocks.locale = locale;
    });

    it("shows the page of a title without opening the database", async () => {
      mocks.db.readReviews.mockResolvedValue({
        reviews: [review()],
        more: false,
      });
      const first = await title();
      closeDatabase();

      expect(await title()).toEqual(first);
      // A move inside the site asks for the data of the page: the same copy answers it.
      expect(await title("", ".data")).toEqual(first);
      expect(mocks.getDb).not.toHaveBeenCalled();
    });

    it("shows the page of a saga without opening the database, in either order", async () => {
      const first = await sagaOf();
      closeDatabase();

      expect(await sagaOf()).toEqual(first);
      expect((await sagaOf("?order=story")).order).toBe("story");
      expect(mocks.getDb).not.toHaveBeenCalled();
    });

    it("shows the list of sagas without opening the database", async () => {
      const first = await sagas();
      closeDatabase();

      expect(await sagas()).toEqual(first);
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  },
);

describe("the copy of the page of a title", () => {
  it("keeps a title with no review for a day, and one with a review for an hour", async () => {
    await title();
    expect(lifetimes()).toEqual(["public, max-age=86400"]);

    edge.store.clear();
    mocks.db.readReviews.mockResolvedValue({
      reviews: [review()],
      more: false,
    });
    await title();
    expect(lifetimes()).toEqual(["public, max-age=3600"]);
  });

  it("ignores a parameter it does not know, and keeps each order and page of the reviews apart", async () => {
    await title();
    closeDatabase();

    await expect(title("?utm_source=x&fbclid=y")).resolves.toBeTruthy();
    await expect(title("?reviews=recent")).rejects.toThrow("database");
    await expect(title("?reviewsPage=2")).rejects.toThrow("database");
  });

  it("keeps each language apart", async () => {
    await title();
    closeDatabase();
    mocks.locale = "en";

    await expect(title()).rejects.toThrow("database");
  });

  it("does not keep a 404, so a title shows as soon as it exists", async () => {
    mocks.db.getMediaDetail.mockResolvedValue(null);
    expect(await thrownStatus(title())).toBe(404);
    expect(edge.spy.put).not.toHaveBeenCalled();

    mocks.db.getMediaDetail.mockResolvedValue(detail());
    expect(await title()).toMatchObject({ title: "Dark" });
  });

  it("does not keep a title that still lacks the language of the visit", async () => {
    mocks.db.getMediaDetail.mockResolvedValue({
      ...detail(),
      titles: { en: "Dark" },
      synopsis: { en: "A town and its secrets." },
    });

    await title();

    expect(edge.spy.put).not.toHaveBeenCalled();
  });

  it("does not keep a page with a part that could not be read: the next visit reads it again", async () => {
    mocks.db.getSagasOfMedia.mockRejectedValueOnce(new Error("timeout"));
    expect((await title()).sagas).toEqual([]);
    expect(edge.spy.put).not.toHaveBeenCalled();

    mocks.db.getSagasOfMedia.mockResolvedValue([
      { slug: "dark", title: "Dark", titles: {} },
    ]);
    expect((await title()).sagas).toEqual([{ slug: "dark", title: "Dark" }]);

    edge.store.clear();
    edge.spy.put.mockClear();
    mocks.db.getRelatedFormats.mockRejectedValueOnce(new Error("timeout"));
    await title();
    mocks.db.getNextEpisode.mockRejectedValueOnce(new Error("timeout"));
    await title();
    expect(edge.spy.put).not.toHaveBeenCalled();
  });

  it("does not keep an old title whose refresh has just started", async () => {
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    mocks.db.getMediaDetail.mockResolvedValue({ ...detail(), fetchedAt: old });

    await title();

    expect(edge.spy.put).not.toHaveBeenCalled();
  });

  it("drops a next episode that aired while the copy was kept", async () => {
    mocks.db.getNextEpisode.mockResolvedValue({
      airDate: "2026-12-20",
      season: 1,
      number: 2,
      name: null,
    });
    vi.useFakeTimers({ now: new Date("2026-12-20T12:00:00Z") });
    try {
      expect((await title()).nextEpisode).toMatchObject({ number: 2 });
      vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
      expect((await title()).nextEpisode).toMatchObject({ number: 2 });
      vi.setSystemTime(new Date("2026-12-22T00:30:00Z"));
      expect((await title()).nextEpisode).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("works with no Cache API: every visit reads the database", async () => {
    mocks.cache = null;

    await title();
    await title();

    expect(mocks.db.getMediaDetail).toHaveBeenCalledTimes(2);
  });
});

describe("a request with a session", () => {
  const signIn = () => {
    mocks.isSignedIn.mockResolvedValue(true);
    mocks.getOptionalUser.mockResolvedValue({ id: "user-1" });
  };

  it("never gets the copy of a title, a saga or the list: it reads the database", async () => {
    await title();
    await sagaOf();
    await sagas();
    signIn();
    edge.spy.match.mockClear();
    mocks.getDb.mockClear();

    expect((await title()).library.signedIn).toBe(true);
    expect((await sagaOf()).signedIn).toBe(true);
    await sagas();

    expect(edge.spy.match).not.toHaveBeenCalled();
    expect(mocks.db.getMediaDetail).toHaveBeenLastCalledWith(
      { fake: "database" },
      id,
      "user-1",
    );
    expect(mocks.db.getSagaBySlug).toHaveBeenLastCalledWith(
      { fake: "database" },
      "dark",
      "user-1",
    );
    expect(mocks.db.listSagas).toHaveBeenCalledTimes(2);
  });

  it("never leaves a copy, so a visitor after it opens the database", async () => {
    signIn();

    await title();
    await sagaOf();
    await sagas();

    expect(edge.spy.put).not.toHaveBeenCalled();
  });

  it("with no account here yet sees what a visitor does, from the database and with no copy", async () => {
    mocks.isSignedIn.mockResolvedValue(true);

    expect((await title()).library.signedIn).toBe(false);

    expect(edge.spy.match).not.toHaveBeenCalled();
    expect(edge.spy.put).not.toHaveBeenCalled();
  });
});

describe("the copy of a saga and of the list of sagas", () => {
  it("lives an hour", async () => {
    await sagaOf();
    await sagas();

    expect(lifetimes()).toEqual([
      "public, max-age=3600",
      "public, max-age=3600",
    ]);
  });

  it("does not keep the 404 of a saga", async () => {
    mocks.db.getSagaBySlug.mockResolvedValue(null);

    expect(await thrownStatus(sagaOf())).toBe(404);
    expect(edge.spy.put).not.toHaveBeenCalled();
  });

  it("keeps each text searched in the list apart", async () => {
    await sagas();
    closeDatabase();

    await expect(sagas("?q=dark")).rejects.toThrow("database");
  });

  it("keeps the list of each language apart: its order is the one of that language", async () => {
    await sagas();
    closeDatabase();
    mocks.locale = "en";

    await expect(sagas()).rejects.toThrow("database");
  });
});

describe("the files of the sitemap", () => {
  it("answer a second request without opening the database", async () => {
    const first = [
      await (await indexLoader()).text(),
      await (await part("pages.xml")).text(),
      await (await part("titles-1.xml")).text(),
    ];
    closeDatabase();

    const index = await indexLoader();
    const pages = await part("pages.xml");
    const titles = await part("titles-1.xml");

    expect([
      await index.text(),
      await pages.text(),
      await titles.text(),
    ]).toEqual(first);
    // Each file has a copy of its own.
    expect(first[0]).toContain("<sitemapindex");
    expect(first[1]).toContain("/sagas/dark</loc>");
    expect(first[2]).toContain(`/media/series/dark-${id}</loc>`);
    expect(titles.headers.get("Cache-Control")).toBe("public, max-age=3600");
    expect(titles.headers.get("Content-Type")).toBe(
      "application/xml; charset=utf-8",
    );
    // A file past the last is a 404 from the count that was kept.
    expect((await part("titles-2.xml")).status).toBe(404);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});

describe("the headers of the pages", () => {
  it("stay private and uncached, with or without a copy of their data", () => {
    for (const page of [titlePage, sagaPage, sagasPage]) {
      expect(page.headers()).toEqual({ "Cache-Control": "private, no-store" });
    }
  });
});
