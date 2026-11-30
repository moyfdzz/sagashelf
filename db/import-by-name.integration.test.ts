import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { matchTitlesByName, type TitleByName } from "../server/db/import";
import { importRows, libraryEntries } from "../server/db/schema";
import { runImport } from "../server/library/import";
import { parseImportFile } from "../server/library/import-file";
import { saveMedia } from "../server/db/media-store";
import type { NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

const title = (
  id: string,
  name: string,
  year: number,
  overrides: Partial<NormalizedMedia> = {},
): NormalizedMedia => ({
  type: id.startsWith("movie/") ? "movie" : "series",
  title: name,
  originalTitle: null,
  year,
  synopsis: {},
  imageUrl: null,
  status: "finished",
  popularity: 1,
  externalId: { provider: "tmdb", id },
  ...overrides,
});

const want = (
  name: string,
  year: number,
  kind: "movie" | "tv" = "movie",
  anime = false,
): TitleByName => ({
  key: `${kind}:${year}:${name}`,
  title: name,
  kind,
  year,
  anime,
});

const found = async (...wanted: TitleByName[]) =>
  Object.fromEntries(
    [...(await matchTitlesByName(db, wanted)).entries()].map(
      ([key, source]) => [key, source.id],
    ),
  );

describe("matchTitlesByName (SAG-52, ADR-072)", () => {
  it("finds a title by its name, its original name or its name in either language, accents and capitals aside", async () => {
    await saveMedia(
      db,
      title("movie/27205", "El origen", 2010, { originalTitle: "Inception" }),
      "es",
    );
    await saveMedia(db, title("movie/150540", "Inside Out", 2015), "en");
    await saveMedia(db, title("movie/150540", "Intensa-Mente", 2015), "es");

    expect(
      await found(
        want("EL ORIGEN", 2010),
        want("inception", 2010),
        want("Inside Out", 2015),
        want("intensa-mente", 2015),
        want("Íntensa-Mente", 2015),
      ),
    ).toEqual({
      "movie:2010:EL ORIGEN": "movie/27205",
      "movie:2010:inception": "movie/27205",
      "movie:2015:Inside Out": "movie/150540",
      "movie:2015:intensa-mente": "movie/150540",
      "movie:2015:Íntensa-Mente": "movie/150540",
    });
  });

  it("needs the same year, the same kind of id and the whole name", async () => {
    await saveMedia(db, title("movie/1", "Dune", 2021));
    await saveMedia(db, title("tv/2", "Dark", 2017));

    expect(
      await found(
        want("Dune", 1984),
        want("Dune", 2021, "tv"),
        want("Dark", 2017, "movie"),
        want("Dun", 2021),
        want("Dune Part Two", 2021),
      ),
    ).toEqual({});
    expect(await found(want("Dark", 2017, "tv"))).toEqual({
      "tv:2017:Dark": "tv/2",
    });
  });

  it("finds only an anime when an anime is asked for, and an anime also when it is not", async () => {
    await saveMedia(db, title("tv/1", "Monster", 2004, { type: "anime" }));
    await saveMedia(db, title("tv/2", "Lost", 2004));

    expect(
      await found(
        want("Monster", 2004, "tv", true),
        want("Lost", 2004, "tv", true),
        want("Monster", 2004, "tv"),
      ),
    ).toEqual({
      "tv:2004:Monster": "tv/1",
    });
  });

  it("answers nothing when two titles fit", async () => {
    await saveMedia(db, title("movie/1", "Solaris", 2002));
    await saveMedia(db, title("movie/2", "Solaris", 2002));

    expect(await found(want("Solaris", 2002))).toEqual({});
  });

  it("never finds a title a person made for themselves", async () => {
    const mediaId = await saveMedia(db, title("movie/1", "Mine", 2020));
    await db.execute(
      sql`UPDATE media_items SET type = 'custom' WHERE id = ${mediaId}`,
    );

    expect(await found(want("Mine", 2020))).toEqual({});
  });

  it("never finds an adult title, which TMDB's own search would not answer either", async () => {
    const mediaId = await saveMedia(db, title("movie/1", "Adult", 2020));
    await db.execute(
      sql`UPDATE media_items SET adult = true WHERE id = ${mediaId}`,
    );

    expect(await found(want("Adult", 2020))).toEqual({});
  });

  it("asks nothing for an empty list", async () => {
    expect(await found()).toEqual({});
  });
});

describe("importing a CSV (SAG-52)", () => {
  it("writes the titles held under their names now, private, and queues the rest with their kind", async () => {
    const mediaId = await saveMedia(
      db,
      title("movie/27205", "El origen", 2010, { originalTitle: "Inception" }),
    );
    const ana = await newUser();
    const parsed = parseImportFile(
      [
        "title,type,year,status,score",
        "Inception,movie,2010,completed,9",
        "Dark,series,2017,watching,",
        "Frieren,anime,2023,,",
        "Dune,book,1965,completed,",
      ].join("\n"),
    );
    if (!parsed.ok) throw new Error(parsed.error);

    const result = await runImport(
      { db, providers: [{ id: "tmdb" }] as never },
      ana.id,
      parsed.value,
      { replace: false, locale: "es" },
    );

    expect(result).toMatchObject({ added: 1, queued: 2 });
    const entries = await db
      .select({
        mediaId: libraryEntries.mediaId,
        status: libraryEntries.status,
        score: libraryEntries.score,
        visibility: libraryEntries.visibility,
      })
      .from(libraryEntries);
    expect(entries).toEqual([
      { mediaId, status: "completed", score: 9, visibility: "private" },
    ]);
    const rows = await db
      .select({
        title: importRows.title,
        state: importRows.state,
        reason: importRows.reason,
        entry: importRows.entry,
      })
      .from(importRows)
      .orderBy(importRows.position);
    expect(
      rows.map(({ title: name, state, reason }) => [name, state, reason]),
    ).toEqual([
      ["Dark (2017)", "pending", null],
      ["Frieren (2023)", "pending", null],
      ["Dune", "skipped", "no_source"],
    ]);
    expect(
      rows.map(({ entry }) => (entry as { match?: unknown } | null)?.match),
    ).toEqual([
      { kind: "tv", title: "Dark", year: 2017, anime: false },
      { kind: "tv", title: "Frieren", year: 2023, anime: true },
      undefined,
    ]);
  });
});
