import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  findMediaByExternalId,
  getMediaDetail,
} from "../server/db/media-detail";
import { saveMedia, saveParts } from "../server/db/media-store";
import type { NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";

const { db, pool } = createTestDb();

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE media_items RESTART IDENTITY CASCADE`);
});

const titan: NormalizedMedia = {
  type: "anime",
  title: "Ataque a los Titanes",
  originalTitle: "進撃の巨人",
  year: 2013,
  synopsis: { es: "La humanidad vive tras enormes muros." },
  imageUrl: "https://image.tmdb.org/t/p/w500/aot.jpg",
  status: "finished",
  popularity: 250,
  externalId: { provider: "tmdb", id: "tv/1429" },
};

describe("getMediaDetail", () => {
  it("reads the authors of a book, and an empty list for a title with none", async () => {
    const book = await saveMedia(db, {
      ...titan,
      type: "book",
      creators: ["Frank Herbert"],
      externalId: { provider: "open_library", id: "OL893414W" },
    });
    const anime = await saveMedia(db, titan);

    expect((await getMediaDetail(db, book, null))?.creators).toEqual([
      "Frank Herbert",
    ]);
    expect((await getMediaDetail(db, anime, null))?.creators).toEqual([]);
  });

  it("reads the genres of a title in the order they were saved, and an empty list for a title with none (SAG-71)", async () => {
    const withGenres = await saveMedia(db, {
      ...titan,
      genres: ["drama", "action", "isekai"],
    });
    const noneFits = await saveMedia(db, {
      ...titan,
      genres: [],
      externalId: { provider: "tmdb", id: "tv/2" },
    });
    const neverAsked = await saveMedia(db, {
      ...titan,
      externalId: { provider: "tmdb", id: "tv/3" },
    });

    expect((await getMediaDetail(db, withGenres, null))?.genres).toEqual([
      "drama",
      "action",
      "isekai",
    ]);
    expect((await getMediaDetail(db, noneFits, null))?.genres).toEqual([]);
    expect((await getMediaDetail(db, neverAsked, null))?.genres).toEqual([]);
  });

  it("leaves out a genre key that is no longer on the list (SAG-71)", async () => {
    const id = await saveMedia(db, { ...titan, genres: ["action"] });
    await db.execute(
      sql`UPDATE media_items SET genres = '["action", "taken_out", 7]'::jsonb WHERE id = ${id}::uuid`,
    );

    expect((await getMediaDetail(db, id, null))?.genres).toEqual(["action"]);
  });

  it("reads a title with its source id and its seasons and episodes in order", async () => {
    const id = await saveMedia(db, titan);
    await saveParts(db, id, [
      {
        kind: "season",
        number: 2,
        title: "Temporada 2",
        airDate: "2017-04-01",
      },
      {
        kind: "season",
        number: 1,
        title: "Temporada 1",
        airDate: "2013-04-07",
      },
      {
        kind: "episode",
        number: 2,
        title: "Ese día",
        airDate: "2013-04-14",
        seasonNumber: 1,
      },
      {
        kind: "episode",
        number: 1,
        title: "A ti, dentro de 2000 años",
        airDate: "2013-04-07",
        seasonNumber: 1,
      },
      {
        kind: "episode",
        number: 1,
        title: "Bestia Titán",
        airDate: "2017-04-01",
        seasonNumber: 2,
      },
    ]);

    const detail = await getMediaDetail(db, id, null);

    expect(detail).toMatchObject({
      id,
      type: "anime",
      title: "Ataque a los Titanes",
      originalTitle: "進撃の巨人",
      year: 2013,
      status: "finished",
      imageUrl: "https://image.tmdb.org/t/p/w500/aot.jpg",
      provider: "tmdb",
      externalId: "tv/1429",
      synopsis: { es: "La humanidad vive tras enormes muros." },
    });
    expect(detail?.fetchedAt).toBeInstanceOf(Date);
    expect(
      detail?.seasons.map((season) => [
        season.number,
        season.episodes.map((episode) => episode.number),
      ]),
    ).toEqual([
      [1, [1, 2]],
      [2, [1]],
    ]);
    expect(detail?.seasons[0]?.episodes[0]).toEqual({
      number: 1,
      title: "A ti, dentro de 2000 años",
      airDate: "2013-04-07",
    });
  });

  it("reads a title with no seasons", async () => {
    const id = await saveMedia(db, {
      ...titan,
      type: "movie",
      externalId: { provider: "tmdb", id: "movie/1" },
    });

    expect((await getMediaDetail(db, id, null))?.seasons).toEqual([]);
  });

  describe("the number of volumes of a manga (SAG-68)", () => {
    const manga = (id: string) =>
      saveMedia(db, {
        ...titan,
        type: "manga",
        externalId: { provider: "mangadex", id },
      });
    const linkSeries = (mediaId: string, seriesId: string | null) =>
      db.execute(sql`
        UPDATE media_items
        SET cross_ids = CASE WHEN ${seriesId}::text IS NULL THEN '{}'::jsonb
                             ELSE jsonb_build_object('mangaupdates', ${seriesId}::text) END
        WHERE id = ${mediaId}::uuid
      `);
    const fromMangaupdates = (
      mediaId: string,
      seriesId: number,
      count: number | null,
    ) =>
      db.execute(sql`
        INSERT INTO media_mangaupdates (media_id, series_id, volume_count, next_check_at)
        VALUES (${mediaId}::uuid, ${seriesId}, ${count}, now())
      `);
    const fromWikidata = (mediaId: string, count: number | null) =>
      db.execute(sql`
        INSERT INTO media_wikidata (media_id, qid, volume_count)
        VALUES (${mediaId}::uuid, 'Q1', ${count})
      `);
    const volumesOf = async (id: string) =>
      (await getMediaDetail(db, id, null))?.volumes;

    it("takes MangaUpdates first, while its series is the one MangaDex gives", async () => {
      const id = await manga("a");
      await linkSeries(id, "55099564912");
      await fromMangaupdates(id, 55099564912, 18);
      await fromWikidata(id, 17);

      expect(await volumesOf(id)).toEqual({
        count: 18,
        source: "mangaupdates",
      });
    });

    it("falls back to Wikidata when MangaUpdates has no number, or answered for another series", async () => {
      const noNumber = await manga("a");
      await linkSeries(noNumber, "1");
      await fromMangaupdates(noNumber, 1, null);
      await fromWikidata(noNumber, 17);
      const otherSeries = await manga("b");
      await linkSeries(otherSeries, "2");
      await fromMangaupdates(otherSeries, 3, 40);
      await fromWikidata(otherSeries, 12);
      const linkDropped = await manga("c");
      await linkSeries(linkDropped, null);
      await fromMangaupdates(linkDropped, 4, 40);
      await fromWikidata(linkDropped, 9);

      expect(await volumesOf(noNumber)).toEqual({
        count: 17,
        source: "wikidata",
      });
      expect(await volumesOf(otherSeries)).toEqual({
        count: 12,
        source: "wikidata",
      });
      expect(await volumesOf(linkDropped)).toEqual({
        count: 9,
        source: "wikidata",
      });
    });

    it("gives none when no source has a number", async () => {
      const unknown = await manga("a");
      const neverAsked = await manga("b");
      await linkSeries(unknown, "5");
      await fromMangaupdates(unknown, 5, null);
      await fromWikidata(unknown, null);

      expect(await volumesOf(unknown)).toBeNull();
      expect(await volumesOf(neverAsked)).toBeNull();
    });

    it("gives none to a title that is not a manga, whatever a row says", async () => {
      const book = await saveMedia(db, {
        ...titan,
        type: "book",
        externalId: { provider: "open_library", id: "OL1W" },
      });
      await linkSeries(book, "6");
      await fromMangaupdates(book, 6, 10);
      await fromWikidata(book, 10);

      expect(await volumesOf(book)).toBeNull();
    });
  });

  it("finds nothing for an id we do not hold", async () => {
    expect(
      await getMediaDetail(db, "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f", null),
    ).toBeNull();
  });

  it("gives no page to a title that a person made themselves", async () => {
    const [row] = (
      await db.execute(sql`
        INSERT INTO media_items (type, title) VALUES ('custom', 'Mi historia') RETURNING id
      `)
    ).rows;
    await db.execute(sql`
      INSERT INTO media_external_ids (media_id, provider, external_id)
      VALUES (${String(row?.id)}::uuid, 'tmdb', 'movie/999')
    `);

    expect(await getMediaDetail(db, String(row?.id), null)).toBeNull();
    expect(
      await findMediaByExternalId(db, "tmdb", "movie/999", null),
    ).toBeNull();
  });
});

describe("findMediaByExternalId", () => {
  it("finds a title by the id its source gave it", async () => {
    const id = await saveMedia(db, titan);

    expect(await findMediaByExternalId(db, "tmdb", "tv/1429", null)).toEqual({
      id,
      type: "anime",
      title: "Ataque a los Titanes",
      shown: true,
    });
  });

  it("finds nothing for an id we do not hold", async () => {
    expect(await findMediaByExternalId(db, "tmdb", "tv/0", null)).toBeNull();
  });
});
