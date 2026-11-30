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

    expect(result).toMatchObject({ added: 1, queued: 3 });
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
      // A book is looked for by name too now, on Open Library (SAG-297).
      ["Dune (1965)", "pending", null],
    ]);
    expect(
      rows.map(({ entry }) => (entry as { match?: unknown } | null)?.match),
    ).toEqual([
      { kind: "tv", title: "Dark", year: 2017, anime: false },
      { kind: "tv", title: "Frieren", year: 2023, anime: true },
      { kind: "book", title: "Dune", year: 1965, author: null },
    ]);
  });
});

describe("matchTitlesByName for books and manga (SAG-297)", () => {
  const book = (id: string, name: string, year: number, creators: string[]) =>
    title(id, name, year, {
      type: "book",
      creators,
      externalId: { provider: "open_library", id },
    });
  const manga = (id: string, name: string, year: number) =>
    title(id, name, year, {
      type: "manga",
      externalId: { provider: "mangadex", id },
    });
  const wantBook = (
    name: string,
    author: string | null,
    year: number | null,
  ): TitleByName => ({
    key: `book:${String(year)}:${String(author)}:${name}`,
    title: name,
    kind: "book",
    year,
    author,
  });
  const wantManga = (name: string, year: number): TitleByName => ({
    key: `manga:${String(year)}:${name}`,
    title: name,
    kind: "manga",
    year,
  });
  const titanId = "304ceac3-8cdb-4fe7-acf7-2b6ff7a60613";

  it("finds a book by the last word of an author, whatever the year, or by the year without one", async () => {
    await saveMedia(
      db,
      book("OL274505W", "Cien años de soledad", 1967, [
        "Gabriel García Márquez",
      ]),
    );

    expect(
      await found(
        wantBook("cien anos de soledad", "García Márquez", 1990),
        wantBook("Cien años de soledad", null, 1967),
        wantBook("Cien años de soledad", "G. Garcia-MARQUEZ.", null),
      ),
    ).toEqual({
      "book:1990:García Márquez:cien anos de soledad": "OL274505W",
      "book:1967:null:Cien años de soledad": "OL274505W",
      "book:null:G. Garcia-MARQUEZ.:Cien años de soledad": "OL274505W",
    });
    expect(
      await found(
        wantBook("Cien años de soledad", "Cortázar", 1967),
        wantBook("Cien años de soledad", null, 1968),
        wantBook("Cien años", "García Márquez", null),
      ),
    ).toEqual({});
  });

  it("answers the id of the book's own catalog, never a title of another kind", async () => {
    await saveMedia(db, book("OL1W", "Monster", 1994, ["Someone"]));
    await saveMedia(db, manga(titanId, "Monster", 1994));
    await saveMedia(db, title("tv/1", "Monster", 1994));

    const sources = await matchTitlesByName(db, [
      wantBook("Monster", null, 1994),
      wantManga("Monster", 1994),
    ]);
    expect(Object.fromEntries(sources)).toEqual({
      "book:1994:null:Monster": { provider: "open_library", id: "OL1W" },
      "manga:1994:Monster": { provider: "mangadex", id: titanId },
    });
  });

  it("reads an author the way the queue does, whatever the letters (code review)", async () => {
    await saveMedia(db, book("OL1W", "The Snowman", 2007, ["Jo Nesbø"]));
    await saveMedia(
      db,
      book("OL2W", "Преступление и наказание", 1866, ["Фёдор Достоевский"]),
    );

    expect(
      await found(
        wantBook("The Snowman", "Nesbø", null),
        wantBook("Преступление и наказание", "Ф. Достоевский", null),
        // An author with no word in it is no author: nothing is found, even by the year.
        wantBook("The Snowman", "—", 2007),
      ),
    ).toEqual({
      "book:null:Nesbø:The Snowman": "OL1W",
      "book:null:Ф. Достоевский:Преступление и наказание": "OL2W",
    });
  });

  it("breaks a tie of two books of one name and author by the year, as the queue does", async () => {
    await saveMedia(db, book("OL1W", "It", 1986, ["Stephen King"]));
    await saveMedia(db, book("OL2W", "It", 2017, ["Other King"]));

    expect(
      await found(
        wantBook("It", "King", 1986),
        wantBook("It", "King", 2017),
        wantBook("It", "King", 1999),
        wantBook("It", "King", null),
      ),
    ).toEqual({
      "book:1986:King:It": "OL1W",
      "book:2017:King:It": "OL2W",
    });
  });

  it("finds a manga by its year, and lists two books of one name and author", async () => {
    await saveMedia(db, manga(titanId, "Shingeki no Kyojin", 2009));
    await saveMedia(db, book("OL1W", "Dune", 1965, ["Frank Herbert"]));
    await saveMedia(db, book("OL2W", "Dune", 1966, ["Frank Herbert"]));
    await saveMedia(db, book("OL3W", "Sin autor", 2000, []));

    expect(
      await found(
        wantManga("shingeki no kyojin", 2009),
        wantManga("Shingeki no Kyojin", 2010),
        wantBook("Dune", "Herbert", null),
        wantBook("Dune", null, 1965),
        wantBook("Sin autor", "Nadie", null),
      ),
    ).toEqual({
      "manga:2009:shingeki no kyojin": titanId,
      "book:1965:null:Dune": "OL1W",
    });
  });
});
