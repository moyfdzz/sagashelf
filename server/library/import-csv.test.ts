import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { convertCsv, looksLikeCsv, splitCsv } from "./import-csv";
import { parseImportFile } from "./import-file";

const rowsOf = (text: string, max = 100) => {
  const result = convertCsv(text, max);
  if (!result.ok) throw new Error(result.error);
  return result.rows;
};

describe("splitCsv (SAG-52)", () => {
  it("reads quotes, doubled quotes, separators and new lines inside quotes", () => {
    expect(
      splitCsv('a,"b, c","say ""hi""","two\nlines"\r\nd,e,,f\n', ",", 10),
    ).toEqual([
      ["a", "b, c", 'say "hi"', "two\nlines"],
      ["d", "e", "", "f"],
    ]);
  });

  it("keeps an empty line as an empty row and drops a byte order mark", () => {
    expect(splitCsv("\uFEFFa,b\n\nc,d", ",", 10)).toEqual([
      ["a", "b"],
      [],
      ["c", "d"],
    ]);
  });

  it("splits on semicolons when asked", () => {
    expect(splitCsv("a;b,c", ";", 10)).toEqual([["a", "b,c"]]);
  });

  it("refuses a quote left open, a row of too many cells and a cell too long", () => {
    expect(splitCsv('a,"b\nc', ",", 10)).toBeNull();
    expect(splitCsv(",".repeat(200), ",", 10)).toBeNull();
    expect(splitCsv(",".repeat(199), ",", 10)).toHaveLength(1);
    expect(splitCsv("x".repeat(100_001), ",", 10)).toBeNull();
    expect(splitCsv(`"${"x".repeat(100_001)}"`, ",", 10)).toBeNull();
    expect(splitCsv("x".repeat(100_000), ",", 10)).toHaveLength(1);
  });

  it("stops reading one row after the most it was asked for", () => {
    expect(splitCsv("a\n".repeat(1000), ",", 5)).toHaveLength(6);
  });
});

describe("looksLikeCsv", () => {
  it("tells a CSV from JSON by its first character", () => {
    expect(looksLikeCsv("title,type\n")).toBe(true);
    expect(looksLikeCsv('\uFEFF  {"a":1}')).toBe(false);
    expect(looksLikeCsv("\n[1]")).toBe(false);
    expect(looksLikeCsv("   ")).toBe(false);
  });
});

describe("convertCsv", () => {
  it("turns a movie, a series and an anime into entries to look for by name and year", () => {
    const rows = rowsOf(
      [
        "Title,TYPE, year ,status,progress,score,started,finished,notes",
        "Inception,movie,2010,completed,,9,2024-01-05,2024-01-06,Great",
        "Breaking Bad,Series,2008,Watching,20,,,,",
        "Frieren,anime,2023,,,,,,",
      ].join("\n"),
    );
    expect(rows).toEqual([
      {
        title: "Inception (2010)",
        match: { kind: "movie", title: "Inception", year: 2010, anime: false },
        status: "completed",
        progress: 0,
        progressUnit: null,
        progressTotal: null,
        score: 9,
        startedAt: "2024-01-05",
        finishedAt: "2024-01-06",
        notes: "Great",
        visibility: "private",
      },
      expect.objectContaining({
        title: "Breaking Bad (2008)",
        match: { kind: "tv", title: "Breaking Bad", year: 2008, anime: false },
        status: "in_progress",
        progress: 20,
      }),
      expect.objectContaining({
        match: { kind: "tv", title: "Frieren", year: 2023, anime: true },
        // No status is a title planned.
        status: "planned",
      }),
    ]);
  });

  it("reads Spanish names of types and statuses, and a file saved with semicolons", () => {
    const rows = rowsOf(
      "title;type;year;status\nEl viaje de Chihiro;película;2001;Visto\nLost;serie;2004;en pausa\n",
    );
    expect(rows.map((row) => [row.match, row.status])).toEqual([
      [
        {
          kind: "movie",
          title: "El viaje de Chihiro",
          year: 2001,
          anime: false,
        },
        "completed",
      ],
      [{ kind: "tv", title: "Lost", year: 2004, anime: false }, "paused"],
    ]);
  });

  it("leaves a word it does not know as it is, for the entry schema to refuse", () => {
    const [row] = rowsOf(
      "title,type,year,status,score,progress\nX,movie,2000,constructor,8.5,-1\n",
    );
    expect(row).toMatchObject({
      status: "constructor",
      score: "8.5",
      progress: "-1",
    });
  });

  it("looks a book up by its author or its year, and a manga by its year (SAG-297)", () => {
    const rows = rowsOf(
      [
        "title,type,year,author",
        "Dune,book,1965,Frank Herbert",
        "Rayuela,libro,,Julio Cortázar",
        "It,book,1986,",
        "Berserk,manga,1989,Kentaro Miura",
      ].join("\n"),
    );
    expect(rows.map((row) => [row.title, row.match])).toEqual([
      [
        "Dune (1965)",
        { kind: "book", title: "Dune", year: 1965, author: "Frank Herbert" },
      ],
      [
        "Rayuela",
        {
          kind: "book",
          title: "Rayuela",
          year: null,
          author: "Julio Cortázar",
        },
      ],
      ["It (1986)", { kind: "book", title: "It", year: 1986, author: null }],
      // The author of a manga is not read: its year tells it apart.
      ["Berserk (1989)", { kind: "manga", title: "Berserk", year: 1989 }],
    ]);
  });

  it("leaves out a year no book can have, and keeps the author (code review)", () => {
    const rows = rowsOf(
      "title,type,year,author\nBeowulf,book,0800,Anónimo\nOld,book,0800,\n",
    );
    expect(rows.map((row) => [row.title, row.match])).toEqual([
      [
        "Beowulf",
        { kind: "book", title: "Beowulf", year: null, author: "Anónimo" },
      ],
      ["Old", undefined],
    ]);
  });

  it("reads a file of books with an author column and no year column", () => {
    const [row] = rowsOf("title,type,author\nPedro Páramo,book,Juan Rulfo\n");
    expect(row?.match).toEqual({
      kind: "book",
      title: "Pedro Páramo",
      year: null,
      author: "Juan Rulfo",
    });
  });

  it("gives no match to a book with neither author nor year, a manga with no year, an unknown type or a row with no year or title", () => {
    const rows = rowsOf(
      [
        "title,type,year,author",
        "Dune,book,,",
        "Berserk,manga,,Kentaro Miura",
        "Thing,podcast,2020,",
        "No year,movie,",
        "Bad year,movie,20201",
        ",movie,2020",
        ",book,2020,Someone",
      ].join("\n"),
    );
    for (const row of rows) {
      expect(row.match).toBeUndefined();
      expect(row.source).toBeUndefined();
    }
    // A title not looked for keeps its plain name.
    expect(rows[0]?.title).toBe("Dune");
  });

  it("uses provider and external_id when a row has both, and never looks it up by name then", () => {
    const [row] = rowsOf(
      "title,type,year,provider,external_id\nDune,book,1965,OpenLibrary,OL893415W\n",
    );
    expect(row).toMatchObject({
      title: "Dune",
      source: { provider: "openlibrary", id: "OL893415W" },
    });
    expect(row?.match).toBeUndefined();
  });

  it("looks a row up by name when it has an id but no provider, and by its id alone when it has both", () => {
    const rows = rowsOf(
      [
        "title,type,year,provider,external_id",
        "Dark,series,2017,,tv/70523",
        "Dark,series,2017,tmdb,tv/70523",
      ].join("\n"),
    );
    expect(rows[0]).toMatchObject({
      title: "Dark (2017)",
      match: { kind: "tv", title: "Dark", year: 2017, anime: false },
    });
    expect(rows[0]?.source).toBeUndefined();
    expect(rows[1]).toMatchObject({
      title: "Dark",
      source: { provider: "tmdb", id: "tv/70523" },
    });
    expect(rows[1]?.match).toBeUndefined();
  });

  it("reads the library table of our own CSV export, not the profile or the viewings", () => {
    const rows = rowsOf(
      [
        "field,value",
        "username,ana",
        "display_name,title",
        "",
        "title,status,progress,progress_unit,progress_total,score,started_at,finished_at,times_watched,notes,visibility,added_at,provider,external_id",
        "'=Formula,completed,3,,,7,2024-01-01,2024-02-01,1,'-note,public,2024-01-01T00:00:00Z,tmdb,tv/1429",
        "",
        "title,started_on,finished_on,notes",
        "Viewing row,2023-01-01,,",
      ].join("\r\n"),
    );
    expect(rows).toEqual([
      {
        title: "=Formula",
        source: { provider: "tmdb", id: "tv/1429" },
        status: "completed",
        progress: 3,
        progressUnit: null,
        progressTotal: null,
        score: 7,
        startedAt: "2024-01-01",
        finishedAt: "2024-02-01",
        notes: "-note",
        // Kept as the file says; it counts only when the person asks to keep it.
        visibility: "public",
      },
    ]);
  });

  it("answers which columns are missing, and that text with no table is not a file", () => {
    expect(convertCsv("title,status\nX,completed\n", 10)).toEqual({
      ok: false,
      error: "csv_columns",
    });
    expect(convertCsv("name,type,year\nX,movie,2000\n", 10)).toEqual({
      ok: false,
      error: "csv_columns",
    });
    expect(convertCsv("title,type\nX,movie\n", 10)).toEqual({
      ok: false,
      error: "csv_columns",
    });
    expect(convertCsv("42", 10)).toEqual({ ok: false, error: "invalid_file" });
    expect(convertCsv('title,type\n"open', 10)).toEqual({
      ok: false,
      error: "invalid_file",
    });
  });

  it("refuses more rows than allowed, counting only the rows of the table", () => {
    const body = (n: number) =>
      `title,type,year\n${"X,movie,2000\n".repeat(n)}`;
    expect(convertCsv(body(3), 3)).toMatchObject({ ok: true });
    expect(convertCsv(body(4), 3)).toEqual({ ok: false, error: "too_many" });
    expect(convertCsv(body(5000), 3)).toEqual({ ok: false, error: "too_many" });
  });

  it("ignores columns it does not read and short rows", () => {
    const [row] = rowsOf(
      "title,poster,type,year,status\nX,http://a,movie,2000\n",
    );
    expect(row).toMatchObject({
      match: { kind: "movie", title: "X", year: 2000, anime: false },
      status: "planned",
    });
  });
});

describe("the template the page links (SAG-297)", () => {
  it("has a row of each kind, and every one is looked for by name", () => {
    const text = readFileSync("public/import-template.csv", "utf8");
    const parsed = parseImportFile(text);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.skipped).toEqual([]);
    expect(parsed.value.toMatch.map(({ entry }) => entry.match.kind)).toEqual([
      "movie",
      "tv",
      "tv",
      "movie",
      "book",
      "book",
      "manga",
    ]);
  });
});
