import { describe, expect, it } from "vitest";

import {
  matchEntrySchema,
  normalizeImported,
  parseImportFile,
  type ImportEntry,
} from "./import-file";
import { maxImportBytes, maxImportEntries } from "./import-limits";

const entry = (overrides: Record<string, unknown> = {}) => ({
  title: "Interestelar",
  source: { provider: "tmdb", id: "movie/157336" },
  status: "completed",
  progress: 0,
  score: 9,
  startedAt: "2026-01-01",
  finishedAt: "2026-01-02",
  notes: "Muy buena",
  viewings: [],
  ...overrides,
});

const file = (entries: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ schemaVersion: 1, libraryEntries: entries, ...extra });

function parsed(text: string) {
  const result = parseImportFile(text);
  if (!result.ok) throw new Error(`Expected a valid file, got ${result.error}`);
  return result.value;
}

describe("parseImportFile", () => {
  it("reads the entries of a file made by the export", () => {
    const { entries, skipped } = parsed(
      file([
        entry({
          viewings: [
            {
              startedOn: "2025-05-01",
              finishedOn: "2025-05-03",
              notes: "Cine",
            },
          ],
        }),
      ]),
    );

    expect(skipped).toEqual([]);
    expect(entries).toEqual([
      {
        key: "tmdb:movie/157336",
        entry: expect.objectContaining({
          status: "completed",
          score: 9,
          viewings: [
            {
              startedOn: "2025-05-01",
              finishedOn: "2025-05-03",
              notes: "Cine",
            },
          ],
        }),
      },
    ]);
  });

  it.each([
    ["not JSON", "this is not json"],
    ["a list", "[]"],
    ["a number", "42"],
    ["null", "null"],
    ["no entries", JSON.stringify({ schemaVersion: 1 })],
    [
      "entries that are not a list",
      JSON.stringify({ schemaVersion: 1, libraryEntries: {} }),
    ],
  ])("refuses a file that is %s", (_name, text) => {
    expect(parseImportFile(text)).toEqual({ ok: false, error: "invalid_file" });
  });

  it("refuses a version it does not know, and a file without one", () => {
    expect(
      parseImportFile(JSON.stringify({ schemaVersion: 2, libraryEntries: [] })),
    ).toEqual({ ok: false, error: "unsupported_version" });
    expect(parseImportFile(JSON.stringify({ libraryEntries: [] }))).toEqual({
      ok: false,
      error: "invalid_file",
    });
  });

  it("refuses a file with more entries than the limit", () => {
    const many = Array.from({ length: maxImportEntries + 1 }, (_, i) =>
      entry({ source: { provider: "tmdb", id: `movie/${i}` } }),
    );

    expect(parseImportFile(file(many))).toEqual({
      ok: false,
      error: "too_many",
    });
  });

  it("refuses text over the byte limit, counting bytes and not characters", () => {
    const big = file([entry({ notes: "ñ".repeat(maxImportBytes / 2) })]);

    expect(parseImportFile(big)).toEqual({ ok: false, error: "invalid_file" });
  });

  it("survives nesting deep enough to break a parser", () => {
    const deep = "[".repeat(200_000) + "]".repeat(200_000);

    expect(parseImportFile(deep)).toEqual({ ok: false, error: "invalid_file" });
    expect(
      parseImportFile(
        `{"schemaVersion":1,"libraryEntries":[${"[".repeat(100_000)}${"]".repeat(100_000)}]}`,
      ).ok,
    ).toBe(true);
  });

  it("reads the visibility, and takes a missing or unknown one as private", () => {
    const visibilityOf = (overrides: Record<string, unknown>) =>
      parsed(file([entry(overrides)])).entries[0]?.entry.visibility;

    expect(visibilityOf({ visibility: "public" })).toBe("public");
    expect(visibilityOf({ visibility: "friends" })).toBe("friends");
    expect(visibilityOf({ visibility: "private" })).toBe("private");
    expect(visibilityOf({})).toBe("private");
    expect(visibilityOf({ visibility: "everyone" })).toBe("private");
    expect(visibilityOf({ visibility: 1 })).toBe("private");
    expect(visibilityOf({ visibility: null })).toBe("private");
  });

  it("ignores everything that is not a library entry field: the profile and ids", () => {
    const { entries } = parsed(
      file(
        [
          entry({
            visibility: "public",
            userId: "00000000-0000-0000-0000-000000000000",
            user_id: "someone-else",
            mediaId: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
            rewatchCount: 99,
          }),
        ],
        { profile: { username: "other" }, lists: [{ title: "x" }] },
      ),
    );

    const read = entries[0]?.entry as ImportEntry;
    expect(Object.keys(read).sort()).toEqual(
      [
        "favoriteRank",
        "favoritedAt",
        "finishedAt",
        "notes",
        "notifyNewEpisodes",
        "progress",
        "progressTotal",
        "progressUnit",
        "score",
        "source",
        "startedAt",
        "status",
        "title",
        "viewings",
        "visibility",
      ].sort(),
    );
  });

  it("lists, and leaves out, the entries that do not pass, and imports the rest", () => {
    const { entries, skipped } = parsed(
      file([
        entry({ source: { provider: "tmdb", id: "movie/1" } }),
        entry({ title: "Sin fuente", source: null }),
        entry({ title: "Estado raro", status: "watching" }),
        entry({ title: "Puntuación", score: 11 }),
        entry({ title: "Progreso", progress: -1 }),
        entry({
          title: "Fechas",
          startedAt: "2026-05-02",
          finishedAt: "2026-05-01",
        }),
        entry({ title: "Fecha falsa", startedAt: "2026-02-31" }),
        entry({ title: "Notas largas", notes: "x".repeat(2001) }),
        entry({
          title: "Id raro",
          source: { provider: "tmdb", id: "movie/1; DROP TABLE" },
        }),
        entry({
          title: "Fuente rara",
          source: { provider: "TMDB'--", id: "movie/2" },
        }),
        "not even an object",
        null,
      ]),
    );

    expect(entries).toHaveLength(1);
    expect(skipped.map((item) => item.reason)).toEqual([
      "no_source",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "no_source",
      "no_source",
    ]);
  });

  it("counts an entry that appears twice once", () => {
    const { entries, skipped } = parsed(file([entry(), entry({ score: 1 })]));

    expect(entries).toHaveLength(1);
    expect(entries[0]?.entry.score).toBe(9);
    expect(skipped).toEqual([{ title: "Interestelar", reason: "duplicate" }]);
  });

  it("trims the notes, counts characters, and drops viewings that are not valid", () => {
    const { entries } = parsed(
      file([
        entry({
          notes: "  una nota \r\n",
          viewings: [
            {
              startedOn: "2025-05-01",
              finishedOn: "2025-05-03",
              notes: "💥".repeat(500),
            },
            { startedOn: "no date", finishedOn: null, notes: null },
          ],
        }),
      ]),
    );

    expect(entries[0]?.entry.notes).toBe("una nota");
    expect(entries[0]?.entry.viewings).toHaveLength(2);
    expect(entries[0]?.entry.viewings[1]).toEqual({
      startedOn: null,
      finishedOn: null,
      notes: null,
    });
  });
});

describe("normalizeImported", () => {
  const series = (episodes: number) => ({ episodes, type: "series" });
  const read = (overrides: Record<string, unknown> = {}) => {
    const [first] = parsed(file([entry(overrides)])).entries;
    if (!first) throw new Error("Expected an entry");
    return first.entry;
  };

  it("gives a completed title all its episodes", () => {
    expect(normalizeImported(read({ progress: 3 }), series(12)).progress).toBe(
      12,
    );
  });

  it("never lets the progress pass the last episode", () => {
    expect(
      normalizeImported(
        read({ status: "in_progress", progress: 999 }),
        series(12),
      ).progress,
    ).toBe(12);
  });

  it("makes a planned title with episodes seen a title in progress", () => {
    expect(
      normalizeImported(
        read({ status: "planned", progress: 2, finishedAt: null }),
        series(12),
      ).status,
    ).toBe("in_progress");
  });

  it("keeps the finish date only for a completed title, and invents no date", () => {
    const paused = normalizeImported(
      read({ status: "paused", finishedAt: "2026-01-02", startedAt: null }),
      series(0),
    );
    const completed = normalizeImported(
      read({ finishedAt: null, startedAt: null }),
      series(0),
    );

    expect(paused).toMatchObject({ finishedAt: null, startedAt: null });
    expect(completed).toMatchObject({ finishedAt: null, startedAt: null });
  });

  it("leaves the progress of a title with no episodes as it is", () => {
    expect(normalizeImported(read({ progress: 5 }), series(0)).progress).toBe(
      5,
    );
  });

  it("keeps the unit and the total of a book, and gives a completed one all its pages", () => {
    const book = { episodes: 0, type: "book" };

    expect(
      normalizeImported(
        read({ progress: 3, progressUnit: "pages", progressTotal: 320 }),
        book,
      ),
    ).toMatchObject({
      progressUnit: "pages",
      progressTotal: 320,
      progress: 320,
    });
    expect(
      normalizeImported(
        read({
          status: "in_progress",
          progress: 999,
          progressUnit: "pages",
          progressTotal: 320,
        }),
        book,
      ).progress,
    ).toBe(320);
  });

  it("reads a book from an older file, without a unit, as pages with no total", () => {
    const next = normalizeImported(
      read({ status: "in_progress", progress: 40 }),
      { episodes: 0, type: "book" },
    );

    expect(next).toMatchObject({
      progressUnit: "pages",
      progressTotal: null,
      progress: 40,
    });
  });

  it("drops a unit the kind of title cannot count", () => {
    const next = normalizeImported(
      read({ progress: 3, progressUnit: "pages", progressTotal: 320 }),
      series(12),
    );

    expect(next).toMatchObject({ progressUnit: null, progressTotal: null });
  });

  it("lets a manga count volumes", () => {
    const next = normalizeImported(
      read({ progressUnit: "volumes", progressTotal: 12 }),
      { episodes: 0, type: "manga" },
    );

    expect(next.progressUnit).toBe("volumes");
  });

  it("ignores a unit or a total that is not valid instead of leaving the entry out", () => {
    const { entries, skipped } = parsed(
      file([entry({ progressUnit: "leagues", progressTotal: -3 })]),
    );

    expect(skipped).toEqual([]);
    expect(entries[0]?.entry).toMatchObject({
      progressUnit: null,
      progressTotal: null,
    });
  });

  it("makes every entry private unless the person keeps the visibility of the file", () => {
    for (const visibility of ["public", "friends", "private"]) {
      const item = read({ visibility });

      expect(normalizeImported(item, series(0)).visibility).toBe("private");
      expect(normalizeImported(item, series(0), false).visibility).toBe(
        "private",
      );
      expect(normalizeImported(item, series(0), true).visibility).toBe(
        visibility,
      );
    }
  });
});

describe("the alerts switch of an entry (SAG-101)", () => {
  const series = { episodes: 12, type: "series" };
  const read = (overrides: Record<string, unknown> = {}) => {
    const [first] = parsed(file([entry(overrides)])).entries;
    if (!first) throw new Error("Expected an entry");
    return first.entry;
  };

  it("reads it as the file says", () => {
    expect(read({ notifyNewEpisodes: false }).notifyNewEpisodes).toBe(false);
    expect(read({ notifyNewEpisodes: true }).notifyNewEpisodes).toBe(true);
  });

  it("reads it as on when the file does not say, as in a file from before the switch existed", () => {
    expect(read().notifyNewEpisodes).toBe(true);
  });

  it.each([["no"], ["false"], [0], [null], [[]]])(
    "reads %j as on: only a real false turns it off",
    (value) => {
      expect(read({ notifyNewEpisodes: value }).notifyNewEpisodes).toBe(true);
    },
  );

  it("goes through the rules of an import as it is", () => {
    expect(
      normalizeImported(read({ notifyNewEpisodes: false }), series)
        .notifyNewEpisodes,
    ).toBe(false);
    expect(normalizeImported(read(), series).notifyNewEpisodes).toBe(true);
  });
});

describe("the favorite mark of an entry (SAG-112)", () => {
  const series = { episodes: 12, type: "series" };
  const read = (overrides: Record<string, unknown> = {}) => {
    const [first] = parsed(file([entry(overrides)])).entries;
    if (!first) throw new Error("Expected an entry");
    return first.entry;
  };

  it("reads the time the file says, with its offset, and answers it in UTC", () => {
    expect(read({ favoritedAt: "2026-11-20T18:30:00.000Z" }).favoritedAt).toBe(
      "2026-11-20T18:30:00.000Z",
    );
    expect(read({ favoritedAt: "2026-11-20T12:30:00-06:00" }).favoritedAt).toBe(
      "2026-11-20T18:30:00.000Z",
    );
  });

  it("reads the first instant taken", () => {
    expect(read({ favoritedAt: "2000-01-01T00:00:00Z" }).favoritedAt).toBe(
      "2000-01-01T00:00:00.000Z",
    );
  });

  it("hands on no offset that Postgres would refuse (SAG-274)", () => {
    expect(read({ favoritedAt: "2026-11-20T00:00:00+23:00" }).favoritedAt).toBe(
      "2026-11-19T01:00:00.000Z",
    );
  });

  it("reads it as not a favorite when the file does not say, as in a file from before favorites", () => {
    expect(read().favoritedAt).toBeNull();
  });

  it.each([
    ["yes"],
    [true],
    ["2026-11-20"],
    ["2026-11-20T18:30:00"],
    [0],
    [[]],
    // Postgres has no year 0: it would make the statement of the whole file fail.
    ["0000-06-01T00:00:00Z"],
    // The year 1 in its own zone, but the year 0 in UTC.
    ["0001-01-01T00:00:00+05:00"],
    // Nothing was marked in the app before the year 2000.
    ["1999-12-31T23:59:59Z"],
    // The year 10000 in UTC, which Postgres cannot read in the standard form.
    ["9999-12-31T23:59:59-05:00"],
  ])(
    "reads %j as not a favorite: only a time with its offset is one",
    (value) => {
      expect(read({ favoritedAt: value }).favoritedAt).toBeNull();
    },
  );

  it("goes through the rules of an import as it is", () => {
    expect(
      normalizeImported(read({ favoritedAt: "2026-11-20T18:30:00Z" }), series)
        .favoritedAt,
    ).toBe("2026-11-20T18:30:00.000Z");
    expect(normalizeImported(read(), series).favoritedAt).toBeNull();
  });
});

describe("the place of a pinned favorite (SAG-275)", () => {
  const series = { episodes: 12, type: "series" };
  const marked = "2026-11-20T18:30:00Z";
  const read = (overrides: Record<string, unknown> = {}) => {
    const [first] = parsed(file([entry(overrides)])).entries;
    if (!first) throw new Error("Expected an entry");
    return first.entry;
  };

  it("reads the place from 1 to 12, as the export writes it, and stores it from 0", () => {
    expect(read({ favoritedAt: marked, favoriteRank: 1 }).favoriteRank).toBe(1);
    expect(
      normalizeImported(read({ favoritedAt: marked, favoriteRank: 1 }), series)
        .favoriteRank,
    ).toBe(0);
    expect(
      normalizeImported(read({ favoritedAt: marked, favoriteRank: 12 }), series)
        .favoriteRank,
    ).toBe(11);
  });

  it("reads it as not pinned when the file does not say, as in a file from before pinning", () => {
    expect(read({ favoritedAt: marked }).favoriteRank).toBeNull();
  });

  it.each([[0], [13], [1.5], ["1"], [true], [-1]])(
    "reads %j as not pinned",
    (value) => {
      expect(
        read({ favoritedAt: marked, favoriteRank: value }).favoriteRank,
      ).toBeNull();
    },
  );

  it("gives no place to an entry that is not a favorite", () => {
    expect(
      normalizeImported(read({ favoriteRank: 2 }), series).favoriteRank,
    ).toBeNull();
  });
});

describe("a day before the year 1 (SAG-274)", () => {
  it.each(["startedAt", "finishedAt"])(
    "leaves out an entry with it in %s, as any date that does not exist",
    (field) => {
      const result = parsed(
        file([
          entry({ startedAt: null, finishedAt: null, [field]: "0000-06-15" }),
          entry({
            title: "Dune",
            source: { provider: "tmdb", id: "movie/438631" },
            startedAt: "0001-01-01",
          }),
        ]),
      );

      expect(result.skipped).toEqual([
        { title: "Interestelar", reason: "invalid" },
      ]);
      expect(result.entries.map(({ entry }) => entry.startedAt)).toEqual([
        "0001-01-01",
      ]);
    },
  );

  it("reads it in a viewing as no date, and keeps the rest of the viewing", () => {
    const { entries, skipped } = parsed(
      file([
        entry({
          viewings: [
            {
              startedOn: "0000-01-01",
              finishedOn: "0000-01-02",
              notes: "Cine",
            },
          ],
        }),
      ]),
    );

    expect(skipped).toEqual([]);
    expect(entries[0]?.entry.viewings).toEqual([
      { startedOn: null, finishedOn: null, notes: "Cine" },
    ]);
  });
});

describe("a CSV of another tracker (SAG-52)", () => {
  const parse = (text: string) => {
    const result = parseImportFile(text);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };

  it("queues the titles to look for, and lists what it cannot read or look up, with a reason", () => {
    const value = parse(
      [
        "title,type,year,status,progress,score,started,finished,notes",
        "Inception,movie,2010,completed,,9,2024-01-05,2024-01-06,",
        "inception,movie,2010,completed,,,,,",
        "Dune,book,,completed,,,,,",
        "Bad score,movie,2001,completed,,11,,,",
        "Half score,movie,2002,completed,,8.5,,,",
        "Odd status,movie,2003,maybe,,,,,",
        "Backwards,movie,2004,completed,,,2024-02-01,2024-01-01,",
        "Not a day,movie,2005,completed,,,2024-02-30,,",
        "No year,series,,watching,,,,,",
      ].join("\n"),
    );
    expect(value.entries).toEqual([]);
    expect(value.toMatch.map(({ key, entry }) => [key, entry.match])).toEqual([
      [
        "match:movie:any:2010:inception",
        { kind: "movie", title: "Inception", year: 2010, anime: false },
      ],
    ]);
    expect(value.skipped).toEqual([
      { title: "inception (2010)", reason: "duplicate" },
      { title: "Dune", reason: "no_source" },
      { title: "Bad score (2001)", reason: "invalid" },
      { title: "Half score (2002)", reason: "invalid" },
      { title: "Odd status (2003)", reason: "invalid" },
      { title: "Backwards (2004)", reason: "invalid" },
      { title: "Not a day (2005)", reason: "invalid" },
      { title: "No year", reason: "no_source" },
    ]);
  });

  it("matches a row with an id exactly, and a long note is not valid", () => {
    const value = parse(
      `title,provider,external_id,notes\nThe Wire,tmdb,tv/1438,ok\nLong,tmdb,tv/1,${"n".repeat(2001)}\n`,
    );
    expect(value.entries.map(({ key, entry }) => [key, entry.notes])).toEqual([
      ["tmdb:tv/1438", "ok"],
    ]);
    expect(value.skipped).toEqual([{ title: "Long", reason: "invalid" }]);
  });

  it("answers with an error a file it cannot read as a table", () => {
    expect(parseImportFile("title,status\nX,completed")).toEqual({
      ok: false,
      error: "csv_columns",
    });
    expect(
      parseImportFile(
        `title,type,year\n${"X,movie,2000\n".repeat(maxImportEntries + 1)}`,
      ),
    ).toEqual({ ok: false, error: "too_many" });
    // The size is checked before anything is read.
    expect(
      parseImportFile(`title,type,year\n${"x".repeat(maxImportBytes)}`),
    ).toEqual({ ok: false, error: "invalid_file" });
  });
});

describe("a book or a manga of a CSV, looked for by name (SAG-297)", () => {
  const parse = (text: string) => {
    const result = parseImportFile(text);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };

  it("queues a book with an author or a year and a manga with a year, and lists the rest", () => {
    const value = parse(
      [
        "title,type,year,author",
        "Dune,book,,Frank Herbert",
        "Dune,book,,Brian Herbert",
        "dune,book,,frank herbert",
        "Dune,book,1965,",
        "Don Quijote,book,1605,Cervantes",
        "Berserk,manga,1989,",
        "Berserk,manga,1990,",
        "BERSERK,manga,1989,",
        "Old,book,999,",
      ].join("\n"),
    );
    expect(value.toMatch.map(({ key }) => key)).toEqual([
      "match:book::frank herbert:dune",
      // Another author is another book of the same name.
      "match:book::brian herbert:dune",
      "match:book:1965::dune",
      // Books are older than films.
      "match:book:1605:cervantes:don quijote",
      "match:manga:1989:berserk",
      "match:manga:1990:berserk",
    ]);
    expect(value.skipped).toEqual([
      { title: "dune", reason: "duplicate" },
      { title: "BERSERK (1989)", reason: "duplicate" },
      { title: "Old", reason: "no_source" },
    ]);
  });

  it("refuses a stored book with neither author nor year, or a manga with no year", () => {
    const entry = {
      title: "Dune",
      status: "planned",
      progress: 0,
      score: null,
      startedAt: null,
      finishedAt: null,
      notes: null,
    };
    expect(
      matchEntrySchema.safeParse({
        ...entry,
        match: { kind: "book", title: "Dune", year: null, author: "  " },
      }).success,
    ).toBe(false);
    expect(
      matchEntrySchema.safeParse({
        ...entry,
        match: { kind: "manga", title: "Dune", year: null },
      }).success,
    ).toBe(false);
    expect(
      matchEntrySchema.safeParse({
        ...entry,
        match: {
          kind: "book",
          title: "Dune",
          year: null,
          author: " Frank Herbert ",
        },
      }).data?.match,
    ).toEqual({
      kind: "book",
      title: "Dune",
      year: null,
      author: "Frank Herbert",
    });
  });
});
