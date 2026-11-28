import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { setEntryFavorite } from "../server/db/favorites";
import { writeEntries, type EntryToWrite } from "../server/db/import";
import { getEntry, listLibrary } from "../server/db/library";
import {
  getProfileSectionPage,
  getProfileSections,
} from "../server/db/profile-library";
import { libraryEntries } from "../server/db/schema";
import { libraryQuerySchema } from "../server/library/schema";
import type { Level, Relationship } from "../server/social/can-view";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** Favorites (SAG-112, ADR-064): the mark, the library, the profile, the export and the import. */

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

let counter = 0;

/** One entry of a person with its own title, written by hand. */
async function entry(
  userId: string,
  values: Partial<typeof libraryEntries.$inferInsert> & {
    type?: "movie" | "series" | "anime" | "book" | "manga";
  } = {},
) {
  counter += 1;
  const { type, ...rest } = values;
  const media = await newMedia({
    type: type ?? "movie",
    title: `Title ${counter}`,
  });
  await db.insert(libraryEntries).values({
    userId,
    mediaId: media.id,
    status: "completed",
    visibility: "public",
    ...rest,
  });
  return media.id;
}

async function rowOf(userId: string, mediaId: string) {
  const [row] = await db
    .select({
      favoritedAt: libraryEntries.favoritedAt,
      updatedAt: sql<string>`(${libraryEntries.updatedAt} AT TIME ZONE 'UTC')::text`,
    })
    .from(libraryEntries)
    .where(
      and(
        eq(libraryEntries.userId, userId),
        eq(libraryEntries.mediaId, mediaId),
      ),
    );
  return row;
}

const at = (iso: string) => new Date(iso);

describe("setEntryFavorite", () => {
  it("marks a title and unmarks it, and getEntry says so", async () => {
    const ana = await newUser();
    const mediaId = await entry(ana.id);

    expect((await getEntry(db, ana.id, mediaId, "es"))?.favorite).toBe(false);
    expect(await setEntryFavorite(db, ana.id, mediaId, true)).toBe(true);
    expect((await getEntry(db, ana.id, mediaId, "es"))?.favorite).toBe(true);
    expect((await rowOf(ana.id, mediaId))?.favoritedAt).not.toBeNull();

    expect(await setEntryFavorite(db, ana.id, mediaId, false)).toBe(true);
    expect((await getEntry(db, ana.id, mediaId, "es"))?.favorite).toBe(false);
    expect((await rowOf(ana.id, mediaId))?.favoritedAt).toBeNull();
  });

  it("keeps the time it was first marked when it is marked again", async () => {
    const ana = await newUser();
    const first = at("2026-01-02T03:04:05Z");
    const mediaId = await entry(ana.id, { favoritedAt: first });

    await setEntryFavorite(db, ana.id, mediaId, true);

    expect((await rowOf(ana.id, mediaId))?.favoritedAt?.getTime()).toBe(
      first.getTime(),
    );
  });

  it("does not move the entry up the list of what was changed lately", async () => {
    const ana = await newUser();
    const mediaId = await entry(ana.id);
    const before = (await rowOf(ana.id, mediaId))?.updatedAt;

    await setEntryFavorite(db, ana.id, mediaId, true);
    await setEntryFavorite(db, ana.id, mediaId, false);

    expect((await rowOf(ana.id, mediaId))?.updatedAt).toBe(before);
  });

  it("changes only the entry of the person of the session, and says when there is none", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const mediaId = await entry(ben.id);

    expect(await setEntryFavorite(db, ana.id, mediaId, true)).toBe(false);
    expect((await rowOf(ben.id, mediaId))?.favoritedAt).toBeNull();
  });
});

describe("the favorites section of the library", () => {
  const query = (search: Record<string, string> = {}) =>
    libraryQuerySchema.parse(search);

  it("lists the favorites of every status first, keeps them in their status, and counts them once", async () => {
    const ana = await newUser();
    const paused = await entry(ana.id, {
      status: "paused",
      favoritedAt: at("2026-01-01T00:00:00Z"),
    });
    const planned = await entry(ana.id, {
      status: "planned",
      favoritedAt: at("2026-01-02T00:00:00Z"),
    });
    await entry(ana.id, { status: "planned" });

    const library = await listLibrary(db, ana.id, query(), "es");

    expect(library.sections.map((section) => section.status)).toEqual([
      "favorites",
      "in_progress",
      "planned",
      "paused",
      "dropped",
      "completed",
    ]);
    const bySection = Object.fromEntries(
      library.sections.map((section) => [
        section.status,
        section.rows.map((row) => row.mediaId).sort(),
      ]),
    );
    expect(bySection.favorites).toEqual([paused, planned].sort());
    expect(bySection.paused).toEqual([paused]);
    expect(bySection.planned).toHaveLength(2);
    expect(library.sections[0]?.total).toBe(2);
    // Three entries, not five: a favorite is counted in its status only.
    expect(library.counts.all).toBe(3);
    expect(library.counts.movie).toBe(3);
    // The rows of the favorites keep their real status.
    expect(library.sections[0]?.rows.map((row) => row.status).sort()).toEqual([
      "paused",
      "planned",
    ]);
  });

  it("applies the tab and the filters to the favorites too", async () => {
    const ana = await newUser();
    await entry(ana.id, {
      type: "book",
      favoritedAt: at("2026-01-01T00:00:00Z"),
    });
    const movie = await entry(ana.id, {
      type: "movie",
      favoritedAt: at("2026-01-01T00:00:00Z"),
    });

    const library = await listLibrary(
      db,
      ana.id,
      query({ type: "movie" }),
      "es",
    );

    expect(library.sections[0]?.rows.map((row) => row.mediaId)).toEqual([
      movie,
    ]);
    expect(library.sections[0]?.total).toBe(1);
  });

  it("has pages of its own, like a status", async () => {
    const ana = await newUser();
    for (let i = 0; i < 13; i += 1) {
      await entry(ana.id, { favoritedAt: at("2026-01-01T00:00:00Z") });
    }

    const second = await listLibrary(
      db,
      ana.id,
      query({ favorites_page: "2" }),
      "es",
    );

    const favorites = second.sections[0];
    expect(favorites).toMatchObject({ total: 13, page: 2, pages: 2 });
    expect(favorites?.rows).toHaveLength(1);
    // The completed section stays on its first page.
    expect(second.sections[5]).toMatchObject({ page: 1 });
    expect(second.sections[5]?.rows).toHaveLength(12);
  });

  it("never shows the favorites of somebody else", async () => {
    const ana = await newUser();
    const ben = await newUser();
    await entry(ben.id, { favoritedAt: at("2026-01-01T00:00:00Z") });

    const library = await listLibrary(db, ana.id, query(), "es");

    expect(library.sections[0]?.total).toBe(0);
  });
});

describe("the favorites of a profile", () => {
  it("shows the newest marked first, of any status, and twelve at most", async () => {
    const ana = await newUser();
    const ids: string[] = [];
    for (let i = 1; i <= 14; i += 1) {
      ids.push(
        await entry(ana.id, {
          status: i % 2 ? "dropped" : "in_progress",
          favoritedAt: at(`2026-01-${String(i).padStart(2, "0")}T00:00:00Z`),
        }),
      );
    }

    const sections = await getProfileSections(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      "es",
    );

    expect(sections.favorites.total).toBe(14);
    expect(sections.favorites.entries.map((e) => e.mediaId)).toEqual(
      ids.slice(2).reverse(),
    );
    // The statuses are not changed by the favorites: the dropped ones have no section.
    expect(sections.in_progress.total).toBe(7);
  });

  // Written by hand: what a stranger, a follower and a friend see of a public profile.
  const seen: [Relationship, Level[]][] = [
    ["stranger", ["public"]],
    ["follower", ["public"]],
    ["friend", ["public", "friends"]],
    ["owner", ["public", "friends", "private"]],
  ];

  it.each(seen)(
    "shows a %s only the favorites whose entry they may see",
    async (relationship, levels) => {
      const ana = await newUser();
      const byLevel: Record<string, string> = {};
      for (const visibility of ["public", "friends", "private"] as const) {
        byLevel[visibility] = await entry(ana.id, {
          visibility,
          favoritedAt: at("2026-01-01T00:00:00Z"),
        });
      }

      const sections = await getProfileSections(
        db,
        ana.id,
        "public",
        relationship,
        null,
        "es",
      );
      const page = await getProfileSectionPage(
        db,
        ana.id,
        "public",
        relationship,
        null,
        { status: "favorites", type: null, page: 1, locale: "es" },
      );

      const expected = levels.map((level) => byLevel[level]).sort();
      expect(sections.favorites.entries.map((e) => e.mediaId).sort()).toEqual(
        expected,
      );
      expect(sections.favorites.total).toBe(levels.length);
      expect(page.entries.map((e) => e.mediaId).sort()).toEqual(expected);
      expect(page.counts.all).toBe(levels.length);
    },
  );

  it("shows nothing of a friends-only profile to a stranger", async () => {
    const ana = await newUser();
    await entry(ana.id, { favoritedAt: at("2026-01-01T00:00:00Z") });

    const sections = await getProfileSections(
      db,
      ana.id,
      "friends",
      "stranger",
      null,
      "es",
    );

    expect(sections.favorites).toEqual({ total: 0, entries: [] });
  });

  it("gives every favorite on its page, the newest marked first, with the counts by type", async () => {
    const ana = await newUser();
    const older = await entry(ana.id, {
      type: "book",
      favoritedAt: at("2026-01-01T00:00:00Z"),
      updatedAt: at("2026-03-01T00:00:00Z"),
    });
    const newer = await entry(ana.id, {
      type: "movie",
      favoritedAt: at("2026-02-01T00:00:00Z"),
      updatedAt: at("2026-01-01T00:00:00Z"),
    });
    await entry(ana.id);

    const page = await getProfileSectionPage(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      { status: "favorites", type: null, page: 1, locale: "es" },
    );

    expect(page.entries.map((e) => e.mediaId)).toEqual([newer, older]);
    expect(page.counts).toMatchObject({ all: 2, book: 1, movie: 1 });
    expect(page.hasMore).toBe(false);
  });
});

describe("favorites in the export and the import", () => {
  const toWrite = (
    mediaId: string,
    favoritedAt: string | null,
  ): EntryToWrite => ({
    mediaId,
    status: "completed",
    progress: 0,
    progressUnit: null,
    progressTotal: null,
    score: null,
    startedAt: null,
    finishedAt: null,
    notes: null,
    visibility: "private",
    notifyNewEpisodes: true,
    favoritedAt,
    favoriteRank: null,
    viewings: [],
  });

  it("writes the time of the file for a new entry, and none when the file has none", async () => {
    const ana = await newUser();
    const marked = (await newMedia({ title: "Uno" })).id;
    const plain = (await newMedia({ title: "Dos" })).id;

    await writeEntries(
      db,
      ana.id,
      [toWrite(marked, "2026-05-06T07:08:09Z"), toWrite(plain, null)],
      false,
    );

    expect((await rowOf(ana.id, marked))?.favoritedAt?.toISOString()).toBe(
      "2026-05-06T07:08:09.000Z",
    );
    expect((await rowOf(ana.id, plain))?.favoritedAt).toBeNull();
  });

  it("writes the first instant Postgres can store, the lowest the import lets through", async () => {
    const ana = await newUser();
    const mediaId = (await newMedia()).id;

    await writeEntries(
      db,
      ana.id,
      [toWrite(mediaId, "0001-01-01T00:00:00Z")],
      false,
    );

    expect((await rowOf(ana.id, mediaId))?.favoritedAt).not.toBeNull();
  });

  it("never writes a time from the future", async () => {
    const ana = await newUser();
    const mediaId = (await newMedia()).id;

    await writeEntries(
      db,
      ana.id,
      [toWrite(mediaId, "2999-01-01T00:00:00Z")],
      false,
    );

    const written = (await rowOf(ana.id, mediaId))?.favoritedAt;
    // Within a day of now (the clock of Docker's Postgres is a little ahead of Node's).
    expect(written?.getTime()).toBeLessThan(Date.now() + 86_400_000);
  });

  it.each([false, true])(
    "keeps the mark of an entry the person already has (replace: %s)",
    async (replace) => {
      const ana = await newUser();
      const own = at("2026-01-01T00:00:00Z");
      const marked = await entry(ana.id, { favoritedAt: own });
      const plain = await entry(ana.id);

      await writeEntries(
        db,
        ana.id,
        [toWrite(marked, null), toWrite(plain, "2026-05-06T07:08:09Z")],
        replace,
      );

      expect((await rowOf(ana.id, marked))?.favoritedAt?.getTime()).toBe(
        own.getTime(),
      );
      expect((await rowOf(ana.id, plain))?.favoritedAt).toBeNull();
    },
  );

  it("is in the data export", async () => {
    const ana = await newUser();
    await entry(ana.id, { favoritedAt: at("2026-01-02T03:04:05Z") });
    await entry(ana.id);

    const data = await exportAccount(db, ana.id);

    const marks = data?.libraryEntries.map((e) => e.favoritedAt);
    expect(marks).toHaveLength(2);
    expect(marks).toContainEqual(at("2026-01-02T03:04:05Z"));
    expect(marks).toContainEqual(null);
  });
});
