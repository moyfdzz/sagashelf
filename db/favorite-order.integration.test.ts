import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { writeEntries, type EntryToWrite } from "../server/db/import";
import { listLibrary } from "../server/db/library";
import {
  getProfileSectionPage,
  getProfileSections,
} from "../server/db/profile-library";
import { libraryQuerySchema } from "../server/library/schema";
import { pinFixtures } from "./favorite-fixtures";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** Who reads the places of pinned favorites (SAG-275, ADR-069): the profile, the library, the export and the import. */

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);
const { at, entry, placesOf } = pinFixtures(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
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

  it("gives a new entry the place a file also gives an entry the person already has", async () => {
    const ana = await newUser();
    // Made first, so its id sorts before the new title's.
    const had = await entry(ana.id);
    const fresh = (await newMedia()).id;

    await writeEntries(db, ana.id, [toWrite(had, 1), toWrite(fresh, 1)], false);

    expect(await placesOf(ana.id)).toEqual({ [fresh]: 1 });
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
