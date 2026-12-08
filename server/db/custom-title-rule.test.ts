import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// SAG-196: "a custom title is not shown to others" is written once, as `sharedTitleSql` in
// `server/db/titles.ts`. Seven queries had their own copy of `type <> 'custom'` and the ones that
// show another person's titles had none. This reads the text of everything under `server/` and
// fails on a new copy, and on a reader of `media_items` that neither uses the rule nor is listed
// here as reading only the data of the person who asked. It reads text, not behavior: the
// integration test of `db/custom-title-rule` is what proves the answers.

const serverDir = fileURLToPath(new URL("../", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "schema" ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

// The text is not stripped of comments: TypeScript has no safe way to tell `--` or `//` in code
// from a comment with a regex, and a comment that spells the rule out is easy to reword.
const sources = sourceFiles(serverDir).map((path) => ({
  path: relative(serverDir, path).replace(/\\/g, "/"),
  code: readFileSync(path, "utf8").replace(/\s+/g, " "),
}));

const shared = "db/titles.ts";

// The rule in any spelling: `type <> 'custom'`, `type != 'custom'` or `type = 'custom'`.
const writesTheRule = /\btype\s*(?:<>|!=|=)\s*'custom'/i;

// A read of the titles table in any spelling: raw SQL or Drizzle.
const readsTitles = /\bmedia_items\b|\bmediaItems\b/;

// One query that reads the table: `FROM media_items`, `JOIN media_items` or the Drizzle spellings.
const readsOfTitles = (code: string) =>
  [
    ...code.matchAll(
      /\b(?:FROM|JOIN)\s+media_items\b|\.(?:from|(?:inner|left|right|full)?join)\(\s*(?:\w+\.)?mediaItems\b/gi,
    ),
  ].length;

const usesTheRule = (code: string) =>
  [...code.matchAll(/\b(?:titleShownSql|sharedTitleSql)\(/g)].length;

// Readers that show the titles of a person to somebody else, and how many separate queries in each
// must use the rule.
const showTitlesToOthers: Record<string, number> = {
  // The titles of a list and the count of titles of each list.
  "db/profile-lists.ts": 2,
  // The three sections of a profile and one page of a section.
  "db/profile-library.ts": 2,
  // The favorites of the site: the titles counted, and the titles shown.
  "db/site-favorites.ts": 2,
  // The events of the feed and the like, both read through one fragment (SAG-22).
  "db/feed.ts": 1,
};

// SAG-247: reads of `media_items` that do not use the rule, per file, as they were checked when
// this list was written (the viewer's own rows, a refresh by id, a join already narrowed by a
// query that uses the rule). A new query that reads the table without the rule raises the count
// and fails. Do not raise a number to make the test pass: use the rule, or say in the pull request
// why the new read only touches rows the viewer owns.
const readsWithoutTheRule: Record<string, number> = {
  "db/library.ts": 1,
  "db/list-items.ts": 1,
  "db/recommendations.ts": 1,
};

// Readers of `media_items` that only ever read the data of the person who asked (their library,
// their stats, their alerts, their own export) or erase it. A new file is not added here to make
// the test pass: it uses the rule, or somebody decides it reads only the viewer's own rows.
const ownRowsOnly = [
  "account/export.ts",
  // The custom titles of the person who asked: every query has their id in its WHERE (SAG-19).
  "db/custom-entries.ts",
  "db/episode-alerts.ts",
  "db/erase-user.ts",
  // The favorites the person pinned, read only by themselves to order them (SAG-275).
  "db/favorite-places.ts",
  // The number of titles of the person's own lists, which hold their own custom titles too.
  "db/lists.ts",
  "db/next-episodes.ts",
  "db/stats.ts",
  // The new volumes of the manga in a person's own library, like the episodes (SAG-103).
  "db/volume-alerts.ts",
];

describe("the rule for a custom title (SAG-196)", () => {
  it("finds the files it is meant to read", () => {
    const paths = sources.map((file) => file.path);
    for (const path of [
      shared,
      ...Object.keys(showTitlesToOthers),
      ...ownRowsOnly,
    ]) {
      expect(paths).toContain(path);
    }
  });

  it("is written in one place", () => {
    const offenders = sources
      .filter((file) => file.path !== shared && writesTheRule.test(file.code))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("is used enough times by each reader of the titles of another person", () => {
    const found = Object.fromEntries(
      sources
        .filter((file) => file.path in showTitlesToOthers)
        .map((file) => [file.path, usesTheRule(file.code)]),
    );
    for (const [path, least] of Object.entries(showTitlesToOthers)) {
      expect(found[path], path).toBeGreaterThanOrEqual(least);
    }
  });

  it("is used by every other reader of the titles, unless it reads the viewer's own rows", () => {
    const offenders = sources
      .filter((file) => file.path !== shared && readsTitles.test(file.code))
      .filter((file) => usesTheRule(file.code) === 0)
      .map((file) => file.path)
      .filter((path) => !ownRowsOnly.includes(path));
    expect(offenders).toEqual([]);
  });

  it("has no new query that reads the titles without the rule (SAG-247)", () => {
    const found = Object.fromEntries(
      sources
        .filter(
          (file) => file.path !== shared && !ownRowsOnly.includes(file.path),
        )
        .map((file): [string, number] => [
          file.path,
          Math.max(0, readsOfTitles(file.code) - usesTheRule(file.code)),
        ])
        .filter(([path, count]) => count > 0 || path in readsWithoutTheRule),
    );
    // Every entry of the list must still name a file that has that many reads (a stale or
    // mistyped entry would otherwise leave room for a new unprotected read).
    const expected = readsWithoutTheRule;
    expect(found).toEqual(expected);
  });

  it("recognizes the spellings it is meant to catch", () => {
    for (const bad of [
      "WHERE m.type <> 'custom'",
      "WHERE type != 'custom'",
      "AND m.type = 'custom'",
      "i--; WHERE m.type <> 'custom'",
    ]) {
      expect(writesTheRule.test(bad), bad).toBe(true);
    }
    expect(
      readsOfTitles("FROM media_items m JOIN media_items x .from(mediaItems)"),
    ).toBe(3);
    expect(writesTheRule.test("const kind = 'custom';")).toBe(false);
    for (const read of [
      "FROM media_items m",
      "JOIN media_items m ON",
      ".from(mediaItems)",
    ]) {
      expect(readsTitles.test(read), read).toBe(true);
    }
  });
});

// SAG-70: "an adult title is shown only to a person who turned it on" is written once, as
// `adultShownSql` in `server/db/titles.ts`, and what counts is the setting of the person who looks.
// The same text checks as above: a copy of the rule fails, and so does a reader of `media_items`
// that neither uses it nor is listed here with the reason it may show every title. The integration
// test `db/adult-title-rule.integration.test.ts` is what proves the answers.

// The rule in any spelling of SQL: the flag of a title tested, or the setting of a person tested. A
// JavaScript property such as `item.adult === true` (a provider mapping) is not a copy.
const adultRuleSpellings = [
  /\bNOT\s+[a-z_]+\.adult\b/i,
  /\b[a-z_]+\.adult\s*(?:=|IS)\s*(?:NOT\s+)?(?:true|false)\b/i,
  /\b(?:WHERE|AND|OR)\s+[a-z_]+\.adult\b/,
  /\badult_content_at\s+IS\b/i,
];
const writesTheAdultRule = {
  test: (code: string) => adultRuleSpellings.some((one) => one.test(code)),
};

// The reads of the titles table, also in the Drizzle spelling of raw SQL (`JOIN ${mediaItems}`).
const adultReadsOfTitles = (code: string) =>
  readsOfTitles(code) +
  [...code.matchAll(/\b(?:FROM|JOIN)\s+\$\{mediaItems\}/g)].length;

const usesTheAdultRule = (code: string) =>
  [...code.matchAll(/\badultShownSql\(/g)].length;

// Readers of `media_items` that may show adult titles to anybody: the person's own full copy of
// "My data", the erasure, the administration (a moderator must see what was reported), and the
// jobs that refresh the catalog by id.
const showsEveryTitle = [
  "account/export.ts",
  "db/admin-content.ts",
  // The person's own custom titles, and the queue of the administration (SAG-19). No catalog
  // writes them, so none is ever rated adult.
  "db/custom-entries.ts",
  "db/custom-moderation.ts",
  "db/erase-user.ts",
  // The import of the person's own file: an adult title we hold is matched by its id, not asked
  // again of the provider, and its entry is written and stays hidden while the setting is off
  // (ADR-058). The match by name of a CSV (SAG-52) leaves adult titles out on its own.
  "db/import.ts",
  "db/media-store.ts",
  "db/moderation.ts",
  "db/next-episodes.ts",
  // A review is read through `reviewShown` (in `reviews.ts`, which uses the rule); the reporter's
  // own report and the moderation actions are the administration.
  "db/review-reports.ts",
  // The job that asks MangaUpdates for the volumes of a manga by its id (SAG-327); it shows nothing.
  "db/volume-counts.ts",
];

// Reads of `media_items` that do not call the rule themselves, per file, as they were checked when
// this list was written. Do not raise a number to make the test pass.
const readsWithoutTheAdultRule: Record<string, number> = {
  // Both reads of `listLibrary` (the counts and the page) go through `filtersOf`, which uses it.
  "db/library.ts": 1,
  // The sagas of a title already shown on its page.
  "db/sagas.ts": 1,
  // The titles of a ranking that was made only from titles that pass the rule.
  "db/site-favorites.ts": 1,
  // Every read of the statistics goes through `ofType`, which uses the rule.
  "db/stats.ts": 8,
  // The manga whose count rose, kept by type and series id; who hears goes through the rule (SAG-103).
  "db/volume-alerts.ts": 1,
  // The job that picks the titles to look up in Wikidata.
  "db/wikidata-store.ts": 1,
};

describe("the rule for an adult title (SAG-70)", () => {
  it("is written in one place", () => {
    const offenders = sources
      .filter(
        (file) => file.path !== shared && writesTheAdultRule.test(file.code),
      )
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("is used by every reader of the titles that is not listed as showing every title", () => {
    const offenders = sources
      .filter((file) => file.path !== shared && readsTitles.test(file.code))
      .filter((file) => usesTheAdultRule(file.code) === 0)
      .map((file) => file.path)
      .filter((path) => !showsEveryTitle.includes(path));
    expect(offenders).toEqual([]);
    for (const path of showsEveryTitle) {
      expect(
        sources.map((file) => file.path),
        path,
      ).toContain(path);
    }
  });

  it("has no new query that reads the titles without the rule", () => {
    const found = Object.fromEntries(
      sources
        .filter(
          (file) =>
            file.path !== shared && !showsEveryTitle.includes(file.path),
        )
        .map((file): [string, number] => [
          file.path,
          Math.max(
            0,
            adultReadsOfTitles(file.code) - usesTheAdultRule(file.code),
          ),
        ])
        .filter(
          ([path, count]) => count > 0 || path in readsWithoutTheAdultRule,
        ),
    );
    expect(found).toEqual(readsWithoutTheAdultRule);
  });

  it("recognizes the spellings it is meant to catch", () => {
    for (const bad of [
      "WHERE NOT m.adult",
      "AND media_items.adult = false",
      "WHERE v.adult_content_at IS NOT NULL",
    ]) {
      expect(writesTheAdultRule.test(bad), bad).toBe(true);
    }
    expect(writesTheAdultRule.test("WHERE m.adult")).toBe(true);
    expect(writesTheAdultRule.test("adult_content_at = NULL,")).toBe(false);
    expect(writesTheAdultRule.test("const adult = true;")).toBe(false);
    expect(writesTheAdultRule.test("if (item.adult === true)")).toBe(false);
    expect(writesTheAdultRule.test("adult: raw.adult ?? false,")).toBe(false);
    expect(
      adultReadsOfTitles("FROM ${libraryEntries} JOIN ${mediaItems} ON"),
    ).toBe(1);
  });
});
