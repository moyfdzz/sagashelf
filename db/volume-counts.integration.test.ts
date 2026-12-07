import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { saveMedia } from "../server/db/media-store";
import {
  libraryEntries,
  mediaItems,
  mediaMangaupdates,
  mediaWikidata,
} from "../server/db/schema";
import {
  findSeriesToCheck,
  saveVolumeCounts,
  type VolumeCountToSave,
} from "../server/db/volume-counts";
import { findTitlesToLookUp, saveWikidata } from "../server/db/wikidata-store";
import type { NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";
import { factories, failsWith } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE media_items, wikidata_items, users RESTART IDENTITY CASCADE`,
  );
});

let counter = 0;
/** A manga of MangaDex, with the id of its series in MangaUpdates when it is given. */
async function addManga(
  seriesId: string | null,
  overrides: Partial<NormalizedMedia> = {},
): Promise<string> {
  counter += 1;
  return saveMedia(db, {
    type: "manga",
    title: `Manga ${counter}`,
    originalTitle: null,
    year: 2020,
    synopsis: {},
    imageUrl: null,
    status: "ongoing",
    popularity: 1,
    crossIds: {
      mal: String(counter),
      ...(seriesId === null ? {} : { mangaupdates: seriesId }),
    },
    externalId: {
      provider: "mangadex",
      id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    },
    ...overrides,
  });
}

const inDays = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000);

const answer = (
  mediaId: string,
  seriesId: number,
  overrides: Partial<VolumeCountToSave> = {},
): VolumeCountToSave => ({
  mediaId,
  seriesId,
  followed: false,
  answered: true,
  volumeCount: 43,
  final: false,
  nextCheckAt: inDays(30),
  ...overrides,
});

const rowOf = async (mediaId: string) =>
  (
    await db
      .select()
      .from(mediaMangaupdates)
      .where(eq(mediaMangaupdates.mediaId, mediaId))
  )[0];

const due = async () =>
  (await findSeriesToCheck(db, 10)).map((row) => row.mediaId);

describe("findSeriesToCheck (SAG-327)", () => {
  it("lists a manga with a series id that was never asked, with the id as a number", async () => {
    const id = await addManga("51239621230");

    expect(await findSeriesToCheck(db, 10)).toEqual([
      { mediaId: id, seriesId: 51239621230, followed: false },
    ]);
  });

  it("leaves out a manga with no series id or one that is not a plain number", async () => {
    await addManga(null);
    await addManga("0");
    await addManga("12a");
    await addManga("1".repeat(16));

    expect(await due()).toEqual([]);
  });

  it("leaves out a title that is not a manga and one a person made", async () => {
    await addManga("5", { type: "book" });
    const custom = await addManga("6");
    await db.execute(
      sql`UPDATE media_items SET type = 'custom' WHERE id = ${custom}::uuid`,
    );

    expect(await due()).toEqual([]);
  });

  it("asks again when it is due, never once the volumes are all out", async () => {
    const waiting = await addManga("1");
    const dueAgain = await addManga("2");
    const done = await addManga("3");
    await saveVolumeCounts(db, [
      answer(waiting, 1),
      answer(dueAgain, 2, { nextCheckAt: inDays(-1) }),
      answer(done, 3, { final: true, nextCheckAt: inDays(-1) }),
    ]);

    expect(await due()).toEqual([dueAgain]);
  });

  it("asks again at once when MangaDex now gives another series", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1, { final: true })]);
    await db.execute(
      sql`UPDATE media_items SET cross_ids = '{"mangaupdates": "2"}' WHERE id = ${id}::uuid`,
    );

    expect(await findSeriesToCheck(db, 10)).toEqual([
      { mediaId: id, seriesId: 2, followed: false },
    ]);
  });

  it("puts the manga in somebody's library first, then the ones never asked", async () => {
    const user = await newUser();
    const asked = await addManga("1");
    const never = await addManga("2");
    const kept = await addManga("3");
    await saveVolumeCounts(db, [
      answer(asked, 1, { nextCheckAt: inDays(-1) }),
      answer(kept, 3, { nextCheckAt: inDays(-1) }),
    ]);
    await db.insert(libraryEntries).values({ userId: user.id, mediaId: kept });

    expect(await due()).toEqual([kept, never, asked]);
    expect((await findSeriesToCheck(db, 1)).map((row) => row.mediaId)).toEqual([
      kept,
    ]);
  });

  describe("a series somebody reads with its alerts on (SAG-103)", () => {
    const read = async (
      mediaId: string,
      entry: { status?: "in_progress" | "planned"; notify?: boolean } = {},
    ) => {
      const user = await newUser();
      await db.insert(libraryEntries).values({
        userId: user.id,
        mediaId,
        status: entry.status ?? "in_progress",
        notifyNewEpisodes: entry.notify ?? true,
      });
    };

    it("is due at once when it was set for a month, and says it is followed", async () => {
      const id = await addManga("1");
      await saveVolumeCounts(db, [answer(id, 1, { nextCheckAt: inDays(30) })]);
      await read(id);

      expect(await findSeriesToCheck(db, 10)).toEqual([
        { mediaId: id, seriesId: 1, followed: true },
      ]);
    });

    it("waits when it was set for a week or less, or failed and waits its day", async () => {
      const week = await addManga("1");
      const failed = await addManga("2");
      await saveVolumeCounts(db, [
        answer(week, 1, { nextCheckAt: inDays(6.9) }),
        answer(failed, 2, { answered: false, nextCheckAt: inDays(1) }),
      ]);
      await read(week);
      await read(failed);

      expect(await due()).toEqual([]);
    });

    it("waits its month when it has no count, since it can give no alert", async () => {
      const webtoon = await addManga("1");
      await saveVolumeCounts(db, [
        answer(webtoon, 1, { volumeCount: null, nextCheckAt: inDays(30) }),
      ]);
      await read(webtoon);

      expect(await due()).toEqual([]);
    });

    it("goes before a series that is due later than a week after its own last check", async () => {
      const followed = await addManga("1");
      const library = await addManga("2");
      await saveVolumeCounts(db, [
        answer(followed, 1, { nextCheckAt: inDays(30) }),
        answer(library, 2, { nextCheckAt: inDays(-0.5) }),
      ]);
      await db.execute(sql`
        UPDATE media_mangaupdates SET checked_at = now() - interval '8 days'
        WHERE media_id = ${followed}::uuid
      `);
      await read(followed);
      await read(library, { status: "planned" });

      expect(await due()).toEqual([followed, library]);
    });

    it("is not followed when it is only planned, its alerts are off, or its volumes are all out", async () => {
      const planned = await addManga("1");
      const muted = await addManga("2");
      const done = await addManga("3");
      await saveVolumeCounts(db, [
        answer(planned, 1),
        answer(muted, 2),
        answer(done, 3, { final: true }),
      ]);
      await read(planned, { status: "planned" });
      await read(muted, { notify: false });
      await read(done);

      expect(await due()).toEqual([]);
    });
  });
});

describe("the volume told (SAG-103)", () => {
  const told = async (mediaId: string, count: number) =>
    db.execute(
      sql`UPDATE media_mangaupdates SET announced_count = ${count} WHERE media_id = ${mediaId}::uuid`,
    );

  it("starts empty, and stays while the same series is answered or fails", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1, { volumeCount: 17 })]);
    expect(await rowOf(id)).toMatchObject({ announcedCount: null });

    await told(id, 17);
    await saveVolumeCounts(db, [answer(id, 1, { volumeCount: 18 })]);
    expect(await rowOf(id)).toMatchObject({
      volumeCount: 18,
      announcedCount: 17,
    });
    await saveVolumeCounts(db, [
      answer(id, 1, { answered: false, volumeCount: null }),
    ]);
    expect(await rowOf(id)).toMatchObject({ announcedCount: 17 });
  });

  it("is forgotten when another series is answered, or fails", async () => {
    const answered = await addManga("2");
    const failed = await addManga("3");
    await saveVolumeCounts(db, [answer(answered, 1), answer(failed, 1)]);
    await told(answered, 43);
    await told(failed, 43);

    await saveVolumeCounts(db, [
      answer(answered, 2, { volumeCount: 5 }),
      answer(failed, 3, { answered: false, volumeCount: null }),
    ]);

    expect(await rowOf(answered)).toMatchObject({
      seriesId: 2,
      announcedCount: null,
    });
    expect(await rowOf(failed)).toMatchObject({
      seriesId: 3,
      announcedCount: null,
    });
  });

  it("refuses a number out of range, through the table", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1)]);

    for (const count of [0, 1001]) {
      expect((await failsWith(told(id, count))).constraint).toBe(
        "media_mangaupdates_announced_count_check",
      );
    }
  });
});

describe("saveVolumeCounts (SAG-327)", () => {
  it("saves the answers and replaces what was held", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1, { volumeCount: 42 })]);
    await saveVolumeCounts(db, [
      answer(id, 1, { volumeCount: 43, final: true }),
    ]);

    expect(await rowOf(id)).toMatchObject({
      seriesId: 1,
      volumeCount: 43,
      final: true,
    });
  });

  it("saves a series with no count", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1, { volumeCount: null })]);

    expect(await rowOf(id)).toMatchObject({ volumeCount: null, final: false });
  });

  it("keeps the count of a series that failed and only moves its next try", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1, { final: true })]);
    const tomorrow = inDays(1);

    await saveVolumeCounts(db, [
      answer(id, 1, {
        answered: false,
        volumeCount: null,
        final: false,
        nextCheckAt: tomorrow,
      }),
    ]);

    const row = await rowOf(id);
    expect(row).toMatchObject({ seriesId: 1, volumeCount: 43, final: true });
    expect(row?.nextCheckAt.getTime()).toBe(tomorrow.getTime());
  });

  it("forgets the count of the old series when the new one failed", async () => {
    const id = await addManga("2");
    await saveVolumeCounts(db, [answer(id, 1, { final: true })]);

    await saveVolumeCounts(db, [
      answer(id, 2, { answered: false, volumeCount: null, final: false }),
    ]);

    expect(await rowOf(id)).toMatchObject({
      seriesId: 2,
      volumeCount: null,
      final: false,
    });
  });

  it("writes a series that failed the first time it was asked, with no count", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [
      answer(id, 1, { answered: false, volumeCount: null }),
    ]);

    expect(await rowOf(id)).toMatchObject({ volumeCount: null, final: false });
  });

  it("saves answers and failures of several manga in one statement", async () => {
    const answered = await addManga("1");
    const failed = await addManga("2");

    await saveVolumeCounts(db, [
      answer(answered, 1),
      answer(failed, 2, { answered: false, volumeCount: null }),
    ]);

    expect(await rowOf(answered)).toMatchObject({ volumeCount: 43 });
    expect(await rowOf(failed)).toMatchObject({ volumeCount: null });
  });

  it("goes with the title when the title is deleted", async () => {
    const id = await addManga("1");
    await saveVolumeCounts(db, [answer(id, 1)]);

    await db.delete(mediaItems).where(eq(mediaItems.id, id));

    expect(await db.select().from(mediaMangaupdates)).toEqual([]);
  });

  it("refuses a count out of range and a series id that is not positive, through the table", async () => {
    const id = await addManga("1");
    for (const count of [0, 1001]) {
      expect(
        (
          await failsWith(
            db.execute(
              sql`INSERT INTO media_mangaupdates (media_id, series_id, volume_count, next_check_at)
                  VALUES (${id}::uuid, 1, ${count}, now())`,
            ),
          )
        ).constraint,
      ).toBe("media_mangaupdates_volume_count_check");
    }
    expect(
      (
        await failsWith(
          db.execute(
            sql`INSERT INTO media_mangaupdates (media_id, series_id, next_check_at)
                VALUES (${id}::uuid, 0, now())`,
          ),
        )
      ).constraint,
    ).toBe("media_mangaupdates_series_id_check");
  });
});

describe("the number of volumes of Wikidata (SAG-327)", () => {
  const resolve = (mediaId: string, volumeCount: number | null) =>
    saveWikidata(db, {
      titles: [{ mediaId, qid: "Q65240543", tvmazeId: null, volumeCount }],
      items: [],
    });

  const wikidataRow = async (mediaId: string) =>
    (
      await db
        .select()
        .from(mediaWikidata)
        .where(eq(mediaWikidata.mediaId, mediaId))
    )[0];

  it("saves the count with the title, and replaces it with the next answer", async () => {
    const id = await addManga(null);

    await resolve(id, 24);
    expect(await wikidataRow(id)).toMatchObject({ volumeCount: 24 });
    expect((await wikidataRow(id))?.volumesCheckedAt).toBeInstanceOf(Date);

    await resolve(id, null);
    expect(await wikidataRow(id)).toMatchObject({ volumeCount: null });
  });

  it("looks up once more a manga found before its count was read, and nothing else", async () => {
    const manga = await addManga(null);
    const book = await addManga(null, { type: "book" });
    for (const id of [manga, book]) await resolve(id, null);
    await db.execute(sql`UPDATE media_wikidata SET volumes_checked_at = NULL`);

    expect(
      (await findTitlesToLookUp(db, 10)).map((title) => title.mediaId),
    ).toEqual([manga]);

    await resolve(manga, 24);
    expect(await findTitlesToLookUp(db, 10)).toEqual([]);
  });

  it("keeps the item of a manga looked up again when the lookup misses", async () => {
    const id = await addManga(null);
    await resolve(id, 24);

    await saveWikidata(db, {
      titles: [{ mediaId: id, qid: null, tvmazeId: null, volumeCount: null }],
      items: [],
    });
    expect(await wikidataRow(id)).toMatchObject({
      qid: "Q65240543",
      volumeCount: null,
    });
    expect(await findTitlesToLookUp(db, 10)).toEqual([]);
  });

  it("refuses a count out of range, through the table", async () => {
    const id = await addManga(null);
    await resolve(id, null);

    expect(
      (
        await failsWith(
          db.execute(
            sql`UPDATE media_wikidata SET volume_count = 0 WHERE media_id = ${id}::uuid`,
          ),
        )
      ).constraint,
    ).toBe("media_wikidata_volume_count_check");
  });
});
