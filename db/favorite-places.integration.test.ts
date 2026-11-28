import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  hasPinnedFavorites,
  listPinnedFavorites,
  moveFavorite,
  pinFavorite,
  unpinFavorite,
} from "../server/db/favorite-places";
import { setEntryFavorite } from "../server/db/favorites";
import { getEntry } from "../server/db/library";
import { libraryEntries } from "../server/db/schema";
import { pinFixtures } from "./favorite-fixtures";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** The places of pinned favorites (SAG-275, ADR-069): the column and the writes. */

const { db, pool } = createTestDb();
const { newUser } = factories(db);
const { entry, placesOf } = pinFixtures(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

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

describe("listPinnedFavorites", () => {
  it("lists every pinned favorite of the person in their order, an adult one hidden while they have it off", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const second = await entry(ana.id, { favoriteRank: 2 });
    const first = await entry(ana.id, { favoriteRank: 0 });
    const adult = await entry(ana.id, { favoriteRank: 1, adult: true });
    await entry(ana.id);
    await entry(ben.id, { favoriteRank: 0 });

    const off = await listPinnedFavorites(db, ana.id, "es");

    expect(off.map((e) => e.mediaId)).toEqual([first, adult, second]);
    // It still takes its place, but nothing of the title leaves the database.
    expect(off[1]).toEqual({ mediaId: adult, hidden: true });
    expect(off[0]).toMatchObject({ hidden: false, type: "movie" });

    await db.execute(
      sql`UPDATE users SET adult_content_at = now() WHERE id = ${ana.id}::uuid`,
    );
    const on = await listPinnedFavorites(db, ana.id, "es");
    expect(on[1]).toMatchObject({ mediaId: adult, hidden: false });
    expect(on[1]?.hidden === false && on[1].title).toMatch(/^Title /);
  });
});
