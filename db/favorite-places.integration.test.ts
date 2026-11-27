import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import {
  hasPinnedFavorites,
  listPinnedFavorites,
  moveFavorite,
  pinFavorite,
  unpinFavorite,
} from "../server/db/favorite-places";
import { setEntryFavorite } from "../server/db/favorites";
import { writeEntries, type EntryToWrite } from "../server/db/import";
import { getEntry, listLibrary } from "../server/db/library";
import {
  getProfileSectionPage,
  getProfileSections,
} from "../server/db/profile-library";
import { libraryEntries } from "../server/db/schema";
import { libraryQuerySchema } from "../server/library/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** The places of pinned favorites (SAG-275, ADR-069): the column, the writes and the readers. */

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

let counter = 0;
const at = (iso: string) => new Date(iso);

/** One entry of a person with its own title, written by hand. A favorite unless told otherwise. */
async function entry(
  userId: string,
  values: Partial<typeof libraryEntries.$inferInsert> & {
    adult?: boolean;
  } = {},
) {
  counter += 1;
  const { adult, ...rest } = values;
  const media = await newMedia({ title: `Title ${counter}`, adult });
  await db.insert(libraryEntries).values({
    userId,
    mediaId: media.id,
    status: "completed",
    visibility: "public",
    favoritedAt: at(
      `2026-01-${String(counter % 28 || 1).padStart(2, "0")}T00:00:00Z`,
    ),
    ...rest,
  });
  return media.id;
}

/** The places of a person, by title, as the database holds them. */
async function placesOf(userId: string): Promise<Record<string, number>> {
  const rows = await db
    .select({
      mediaId: libraryEntries.mediaId,
      rank: libraryEntries.favoriteRank,
    })
    .from(libraryEntries)
    .where(
      and(
        eq(libraryEntries.userId, userId),
        sql`${libraryEntries.favoriteRank} IS NOT NULL`,
      ),
    );
  return Object.fromEntries(rows.map((row) => [row.mediaId, Number(row.rank)]));
}

async function updatedAtOf(userId: string, mediaId: string) {
  const [row] = await db
    .select({
      at: sql<string>`(${libraryEntries.updatedAt} AT TIME ZONE 'UTC')::text`,
    })
    .from(libraryEntries)
    .where(
      and(
        eq(libraryEntries.userId, userId),
        eq(libraryEntries.mediaId, mediaId),
      ),
    );
  return row?.at;
}

/** The code of the error a statement fails with, from Drizzle's wrapper or the driver. */
async function failureOf(run: Promise<unknown>): Promise<string | null> {
  try {
    await run;
    return null;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code ?? "unknown";
  }
}

describe("the column favorite_rank", () => {
  it("takes a place from 0 to 11, and refuses 12 and -1", async () => {
    const ana = await newUser();
    await entry(ana.id, { favoriteRank: 0 });
    await entry(ana.id, { favoriteRank: 11 });

    expect(await failureOf(entry(ana.id, { favoriteRank: 12 }))).toBe("23514");
    expect(await failureOf(entry(ana.id, { favoriteRank: -1 }))).toBe("23514");
  });

  it("refuses a place for an entry that is not a favorite", async () => {
    const ana = await newUser();

    expect(
      await failureOf(entry(ana.id, { favoritedAt: null, favoriteRank: 0 })),
    ).toBe("23514");
  });

  it("refuses two favorites of one person in one place, and lets two people use the same one", async () => {
    const ana = await newUser();
    const ben = await newUser();
    await entry(ana.id, { favoriteRank: 0 });
    await entry(ben.id, { favoriteRank: 0 });

    expect(await failureOf(entry(ana.id, { favoriteRank: 0 }))).toBe("23505");
    // Any number of favorites without a place.
    await entry(ana.id);
    await entry(ana.id);
  });

  it("lets one statement swap two places: the check waits for the end of the statement", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });
    const second = await entry(ana.id, { favoriteRank: 1 });

    await db.execute(sql`
      UPDATE library_entries SET favorite_rank = 1 - favorite_rank
      WHERE user_id = ${ana.id}::uuid AND favorite_rank IS NOT NULL
    `);

    expect(await placesOf(ana.id)).toEqual({ [first]: 1, [second]: 0 });
  });
});

describe("pinFavorite", () => {
  it("pins after the ones already pinned, and getEntry says so", async () => {
    const ana = await newUser();
    const first = await entry(ana.id);
    const second = await entry(ana.id);

    expect(await pinFavorite(db, ana.id, first)).toBe("saved");
    expect(await pinFavorite(db, ana.id, second)).toBe("saved");

    expect(await placesOf(ana.id)).toEqual({ [first]: 0, [second]: 1 });
    expect((await getEntry(db, ana.id, first, "es"))?.pinned).toBe(true);
    expect(await hasPinnedFavorites(db, ana.id)).toBe(true);
  });

  it("changes nothing when it is pinned already", async () => {
    const ana = await newUser();
    const first = await entry(ana.id);
    const second = await entry(ana.id);
    await pinFavorite(db, ana.id, first);
    await pinFavorite(db, ana.id, second);

    expect(await pinFavorite(db, ana.id, first)).toBe("saved");

    expect(await placesOf(ana.id)).toEqual({ [first]: 0, [second]: 1 });
  });

  it("refuses a thirteenth and writes nothing", async () => {
    const ana = await newUser();
    for (let place = 0; place < 12; place++) {
      await entry(ana.id, { favoriteRank: place });
    }
    const extra = await entry(ana.id);
    const before = await placesOf(ana.id);

    expect(await pinFavorite(db, ana.id, extra)).toBe("full");

    expect(await placesOf(ana.id)).toEqual(before);
  });

  it("closes the gaps of the others when it pins", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 2 });
    const second = await entry(ana.id, { favoriteRank: 7 });
    const third = await entry(ana.id);

    expect(await pinFavorite(db, ana.id, third)).toBe("saved");

    expect(await placesOf(ana.id)).toEqual({
      [first]: 0,
      [second]: 1,
      [third]: 2,
    });
  });

  it("pins only a favorite of the person of the session", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const notFavorite = await entry(ana.id, { favoritedAt: null });
    const bens = await entry(ben.id);

    expect(await pinFavorite(db, ana.id, notFavorite)).toBe("missing");
    expect(await pinFavorite(db, ana.id, bens)).toBe("missing");

    expect(await placesOf(ana.id)).toEqual({});
    expect(await placesOf(ben.id)).toEqual({});
  });

  it("does not move the entry up the list of recent changes", async () => {
    const ana = await newUser();
    const mediaId = await entry(ana.id);
    const before = await updatedAtOf(ana.id, mediaId);

    await pinFavorite(db, ana.id, mediaId);
    await moveFavorite(db, ana.id, mediaId, "down");
    await unpinFavorite(db, ana.id, mediaId);

    expect(await updatedAtOf(ana.id, mediaId)).toBe(before);
  });
});

describe("unpinFavorite", () => {
  it("takes it off the profile, keeps it a favorite, and numbers the rest again", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });
    const second = await entry(ana.id, { favoriteRank: 1 });
    const third = await entry(ana.id, { favoriteRank: 2 });

    expect(await unpinFavorite(db, ana.id, second)).toBe("saved");

    expect(await placesOf(ana.id)).toEqual({ [first]: 0, [third]: 1 });
    expect((await getEntry(db, ana.id, second, "es"))?.favorite).toBe(true);
  });

  it("answers missing for one that is not pinned, or not the person's", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const loose = await entry(ana.id);
    const bens = await entry(ben.id, { favoriteRank: 0 });

    expect(await unpinFavorite(db, ana.id, loose)).toBe("missing");
    expect(await unpinFavorite(db, ana.id, bens)).toBe("missing");

    expect(await placesOf(ben.id)).toEqual({ [bens]: 0 });
  });
});

describe("moveFavorite", () => {
  it("swaps a favorite with the one above or below it", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });
    const second = await entry(ana.id, { favoriteRank: 1 });
    const third = await entry(ana.id, { favoriteRank: 2 });

    expect(await moveFavorite(db, ana.id, third, "up")).toBe("saved");
    expect(await placesOf(ana.id)).toEqual({
      [first]: 0,
      [third]: 1,
      [second]: 2,
    });

    expect(await moveFavorite(db, ana.id, first, "down")).toBe("saved");
    expect(await placesOf(ana.id)).toEqual({
      [third]: 0,
      [first]: 1,
      [second]: 2,
    });
  });

  it("writes nothing when it is already at the end it is moved towards", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });
    const last = await entry(ana.id, { favoriteRank: 1 });
    const before = await db.execute(
      sql`SELECT xmin::text AS x FROM library_entries WHERE user_id = ${ana.id}::uuid ORDER BY id`,
    );

    expect(await moveFavorite(db, ana.id, first, "up")).toBe("saved");
    expect(await moveFavorite(db, ana.id, last, "down")).toBe("saved");

    const after = await db.execute(
      sql`SELECT xmin::text AS x FROM library_entries WHERE user_id = ${ana.id}::uuid ORDER BY id`,
    );
    expect(after.rows).toEqual(before.rows);
  });

  it("answers missing for a favorite that is not pinned, or not the person's", async () => {
    const ana = await newUser();
    const ben = await newUser();
    await entry(ana.id, { favoriteRank: 0 });
    const loose = await entry(ana.id);
    const bens = await entry(ben.id, { favoriteRank: 0 });
    await entry(ben.id, { favoriteRank: 1 });

    expect(await moveFavorite(db, ana.id, loose, "up")).toBe("missing");
    expect(await moveFavorite(db, ana.id, bens, "down")).toBe("missing");

    expect((await placesOf(ben.id))[bens]).toBe(0);
  });
});

describe("unmarking a favorite", () => {
  it("drops its place in the same statement", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });
    const second = await entry(ana.id, { favoriteRank: 1 });

    expect(await setEntryFavorite(db, ana.id, first, false)).toBe(true);

    expect(await placesOf(ana.id)).toEqual({ [second]: 1 });
  });

  it("keeps the place when it is marked again", async () => {
    const ana = await newUser();
    const first = await entry(ana.id, { favoriteRank: 0 });

    expect(await setEntryFavorite(db, ana.id, first, true)).toBe(true);

    expect(await placesOf(ana.id)).toEqual({ [first]: 0 });
  });
});

describe("the order of the favorites", () => {
  it("shows the pinned ones first in their places, then the newest marked, on the profile and its page", async () => {
    const ana = await newUser();
    const oldPinned = await entry(ana.id, {
      favoritedAt: at("2026-01-01T00:00:00Z"),
      favoriteRank: 0,
    });
    const newerPinned = await entry(ana.id, {
      favoritedAt: at("2026-03-01T00:00:00Z"),
      favoriteRank: 1,
    });
    const newest = await entry(ana.id, {
      favoritedAt: at("2026-05-01T00:00:00Z"),
    });
    const older = await entry(ana.id, {
      favoritedAt: at("2026-02-01T00:00:00Z"),
    });
    const expected = [oldPinned, newerPinned, newest, older];

    const sections = await getProfileSections(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      "es",
    );
    expect(sections.favorites.entries.map((e) => e.mediaId)).toEqual(expected);

    const page = await getProfileSectionPage(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      { status: "favorites", type: null, page: 1, locale: "es" },
    );
    expect(page.entries.map((e) => e.mediaId)).toEqual(expected);
  });

  it("puts a pinned favorite on the first page of See all, wherever its id falls", async () => {
    const ana = await newUser();
    for (let n = 0; n < 25; n++) {
      await entry(ana.id, { favoritedAt: new Date(Date.UTC(2026, 0, 1 + n)) });
    }
    // The last one made, and the oldest marked: by id or by time it would be on page 2.
    const pinned = await entry(ana.id, {
      favoritedAt: at("2020-01-01T00:00:00Z"),
      favoriteRank: 0,
    });

    const page = await getProfileSectionPage(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      { status: "favorites", type: null, page: 1, locale: "es" },
    );

    expect(page.entries).toHaveLength(24);
    expect(page.entries[0]?.mediaId).toBe(pinned);
    expect(page.hasMore).toBe(true);
  });

  it("leaves out a pinned entry the viewer may not see, and the next one takes its turn", async () => {
    const ana = await newUser();
    await entry(ana.id, { favoriteRank: 0, visibility: "private" });
    const shown = await entry(ana.id, { favoriteRank: 1 });
    const loose = await entry(ana.id);

    const sections = await getProfileSections(
      db,
      ana.id,
      "public",
      "stranger",
      null,
      "es",
    );

    expect(sections.favorites.entries.map((e) => e.mediaId)).toEqual([
      shown,
      loose,
    ]);
    expect(sections.favorites.total).toBe(2);
  });

  it("fills the twelve places of the profile: pinned first, then the newest marked", async () => {
    const ana = await newUser();
    const pinned: string[] = [];
    for (let place = 0; place < 3; place++) {
      pinned.push(
        await entry(ana.id, {
          favoritedAt: at("2025-01-01T00:00:00Z"),
          favoriteRank: place,
        }),
      );
    }
    const loose: string[] = [];
    for (let n = 0; n < 12; n++) {
      loose.push(
        await entry(ana.id, {
          favoritedAt: new Date(Date.UTC(2026, 0, 1 + n)),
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

    expect(sections.favorites.entries.map((e) => e.mediaId)).toEqual([
      ...pinned,
      ...loose.slice(3).reverse(),
    ]);
    expect(sections.favorites.total).toBe(15);
  });

  it("is the order of the favorites of the library by Recent, and not by the other sorts", async () => {
    const ana = await newUser();
    const pinned = await entry(ana.id, {
      favoritedAt: at("2026-01-01T00:00:00Z"),
      favoriteRank: 0,
    });
    const loose = await entry(ana.id, {
      favoritedAt: at("2026-02-01T00:00:00Z"),
    });
    // The loose one changed last: by `updated_at` it would come first.
    await db.execute(
      sql`UPDATE library_entries SET updated_at = now() + interval '1 hour' WHERE media_id = ${loose}::uuid`,
    );
    await db.execute(
      sql`UPDATE media_items SET title = 'Zeta' WHERE id = ${pinned}::uuid`,
    );
    await db.execute(
      sql`UPDATE media_items SET title = 'Alfa' WHERE id = ${loose}::uuid`,
    );

    const favoritesOf = async (sort: string) =>
      (
        await listLibrary(
          db,
          ana.id,
          libraryQuerySchema.parse(sort ? { sort } : {}),
          "es",
        )
      ).sections
        .find((section) => section.status === "favorites")
        ?.rows.map((row) => row.mediaId);

    expect(await favoritesOf("")).toEqual([pinned, loose]);
    expect(await favoritesOf("title")).toEqual([loose, pinned]);
  });
});

describe("listPinnedFavorites", () => {
  it("lists the person's pinned favorites in their order, and an adult one only while they have it on", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const second = await entry(ana.id, { favoriteRank: 1 });
    const first = await entry(ana.id, { favoriteRank: 0 });
    const adult = await entry(ana.id, { favoriteRank: 2, adult: true });
    await entry(ana.id);
    await entry(ben.id, { favoriteRank: 0 });

    const ids = async () =>
      (await listPinnedFavorites(db, ana.id, "es")).map((e) => e.mediaId);

    expect(await ids()).toEqual([first, second]);
    await db.execute(
      sql`UPDATE users SET adult_content_at = now() WHERE id = ${ana.id}::uuid`,
    );
    expect(await ids()).toEqual([first, second, adult]);
  });
});

describe("the places in the export and the import", () => {
  const toWrite = (
    mediaId: string,
    favoriteRank: number | null,
    favoritedAt: string | null = "2026-05-06T07:08:09Z",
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
    favoriteRank,
    viewings: [],
  });

  it("exports the place from 1, and null for a favorite that is not pinned", async () => {
    const ana = await newUser();
    await entry(ana.id, { favoriteRank: 0 });
    await entry(ana.id, { favoriteRank: 11 });
    await entry(ana.id);

    const data = await exportAccount(db, ana.id);

    expect(data?.libraryEntries.map((e) => e.favoriteRank).sort()).toEqual([
      1,
      12,
      null,
    ]);
  });

  it("writes the place of a new favorite, but not of an entry that is not one", async () => {
    const ana = await newUser();
    const pinned = (await newMedia()).id;
    const plain = (await newMedia()).id;

    await writeEntries(
      db,
      ana.id,
      [toWrite(pinned, 4), toWrite(plain, 5, null)],
      false,
    );

    expect(await placesOf(ana.id)).toEqual({ [pinned]: 4 });
  });

  it("leaves a place another entry of the person holds, and gives a place twice in the file once", async () => {
    const ana = await newUser();
    const held = await entry(ana.id, { favoriteRank: 0 });
    const taken = (await newMedia()).id;
    const twiceA = (await newMedia()).id;
    const twiceB = (await newMedia()).id;

    const written = await writeEntries(
      db,
      ana.id,
      [toWrite(taken, 0), toWrite(twiceA, 3), toWrite(twiceB, 3)],
      false,
    );

    expect(written.added).toBe(3);
    const places = await placesOf(ana.id);
    expect(places[held]).toBe(0);
    expect(places[taken]).toBeUndefined();
    expect(Object.values(places).filter((place) => place === 3)).toHaveLength(
      1,
    );
  });

  it.each([false, true])(
    "keeps the place of an entry the person already has (replace: %s)",
    async (replace) => {
      const ana = await newUser();
      const pinned = await entry(ana.id, { favoriteRank: 2 });
      const loose = await entry(ana.id);

      await writeEntries(
        db,
        ana.id,
        [toWrite(pinned, 7), toWrite(loose, 8)],
        replace,
      );

      expect(await placesOf(ana.id)).toEqual({ [pinned]: 2 });
    },
  );
});
