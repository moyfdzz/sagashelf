import { describe, expect, it } from "vitest";

import { convertCsv, splitCsv } from "./import-csv";
import { parseImportFile } from "./import-file";

// What the review of SAG-52 asked of the CSV reader.

const rowsOf = (text: string, max = 100) => {
  const result = convertCsv(text, max);
  if (!result.ok) throw new Error(result.error);
  return result.rows;
};

describe("a CSV of another tracker, after the review (SAG-52)", () => {
  it("looks for an anime film among the films that are anime", () => {
    const rows = rowsOf(
      [
        "title,type,year",
        "Your Name,anime movie,2016",
        "Akira,Película de anime,1988",
        "Perfect Blue,anime_film,1997",
        "Monster,anime-series,2004",
      ].join("\n"),
    );
    expect(rows.map((row) => row.match)).toEqual([
      { kind: "movie", title: "Your Name", year: 2016, anime: true },
      { kind: "movie", title: "Akira", year: 1988, anime: true },
      { kind: "movie", title: "Perfect Blue", year: 1997, anime: true },
      { kind: "tv", title: "Monster", year: 2004, anime: true },
    ]);
  });

  it("skips empty lines inside the table, and before it", () => {
    const rows = rowsOf(
      [
        "",
        "",
        "title,type,year",
        "One,movie,2001",
        "",
        "Two,movie,2002",
        "",
        "",
        "Three,movie,2003",
        "",
      ].join("\n"),
    );
    expect(rows.map((row) => row.title)).toEqual([
      "One (2001)",
      "Two (2002)",
      "Three (2003)",
    ]);
  });

  it("ends the table at an empty line only when another table's header follows", () => {
    const rows = rowsOf(
      [
        "title,type,year,notes",
        "One,movie,2001,",
        "",
        "Title,movie,2002,a row whose name is Title",
        "",
        "title,started_on,finished_on,notes",
        "Viewing,2023-01-01,,",
      ].join("\n"),
    );
    expect(rows.map((row) => row.title)).toEqual([
      "One (2001)",
      "Title (2002)",
    ]);
  });

  it("does not count empty lines toward the most rows", () => {
    const text = `title,type,year\n${"X,movie,2000\n\n".repeat(3)}`;
    expect(convertCsv(text, 3)).toMatchObject({ ok: true });
    expect(splitCsv("a\n\n\n\nb\n", ",", 1)).toEqual([
      ["a"],
      [],
      [],
      [],
      ["b"],
    ]);
  });

  it("reads a score of 0 as no score", () => {
    const [row] = rowsOf("title,type,year,score\nX,movie,2000,0\n");
    expect(row?.score).toBeNull();
  });

  it("reads status words written with underscores or dashes", () => {
    const rows = rowsOf(
      [
        "title,type,year,status",
        "A,movie,2001,plan_to_watch",
        "B,movie,2002,On-Hold",
        "C,movie,2003,in_progress",
        "D,movie,2004,want to see",
      ].join("\n"),
    );
    expect(rows.map((row) => row.status)).toEqual([
      "planned",
      "paused",
      "in_progress",
      "planned",
    ]);
  });

  it("keeps room for the year in a long name, so the name shown is never blank", () => {
    const long = "a".repeat(400);
    const parsed = parseImportFile(`title,type,year\n${long},movie,2000\n`);
    if (!parsed.ok) throw new Error(parsed.error);
    const [item] = parsed.value.toMatch;
    expect(item?.entry.title).toBe(`${"a".repeat(293)} (2000)`);
    expect(item?.entry.match.title).toBe("a".repeat(293));
  });

  it("reads the visibility of a row, which the schema keeps only when it is a level", () => {
    const parsed = parseImportFile(
      [
        "title,visibility,provider,external_id",
        "A,public,tmdb,movie/1",
        "B,everyone,tmdb,movie/2",
        "C,,tmdb,movie/3",
      ].join("\n"),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.entries.map(({ entry }) => entry.visibility)).toEqual([
      "public",
      "private",
      "private",
    ]);
  });

  it("tells an anime from a title of any type of the same name and year", () => {
    const parsed = parseImportFile(
      "title,type,year\nMonster,series,2004\nMonster,anime,2004\nMonster,anime,2004\n",
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.toMatch.map(({ key }) => key)).toEqual([
      "match:tv:any:2004:monster",
      "match:tv:2004:monster",
    ]);
    expect(parsed.value.skipped).toEqual([
      { title: "Monster (2004)", reason: "duplicate" },
    ]);
  });
});
