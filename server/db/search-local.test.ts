import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { formQuery, tsQueryWords } from "./search-local";

describe("formQuery", () => {
  const built = (words: string[]) =>
    new PgDialect().sqlToQuery(formQuery(words));

  it("folds each word in the database, quoted, and lets only the last one be unfinished (SAG-288)", () => {
    const { sql, params } = built(["łodz", "straß"]);
    const word = (n: number, end: string) =>
      `to_tsquery('simple', '''' || replace(replace(immutable_unaccent($${n}::text), '\\', '\\\\'), '''', '''''') || ${end})`;
    expect(sql).toBe(`(${word(1, "''''")} && ${word(2, "''':*'")})`);
    expect(params).toEqual(["łodz", "straß"]);
  });

  it("sends the words as parameters, never inside the text of the statement", () => {
    const { sql, params } = built(["dune"]);
    expect(sql).not.toContain("dune");
    expect(params).toEqual(["dune"]);
  });
});

describe("tsQueryWords", () => {
  it("splits the form into its words", () => {
    expect(tsQueryWords("one pie")).toEqual(["one", "pie"]);
    expect(tsQueryWords("dune")).toEqual(["dune"]);
  });

  it("keeps only letters and digits, so the text cannot add operators", () => {
    expect(tsQueryWords("a | b & !c")).toEqual(["a", "b", "c"]);
    expect(tsQueryWords("dune:*) | (x")).toEqual(["dune", "x"]);
    expect(tsQueryWords("'; drop table users; --")).toEqual([
      "drop",
      "table",
      "users",
    ]);
  });

  it("keeps words of other scripts, and letters that only the database folds", () => {
    expect(tsQueryWords("進撃の巨人")).toEqual(["進撃の巨人"]);
    expect(tsQueryWords("łodz straße")).toEqual(["łodz", "straße"]);
  });

  it("keeps the marks and joiners that words are written with (SAG-286)", () => {
    expect(tsQueryWords("दंगल ผีเสื้อ")).toEqual(["दंगल", "ผีเสื้อ"]);
    expect(tsQueryWords("می\u{200c}خواهم")).toEqual(["می\u{200c}خواهم"]);
  });

  it("splits on any space, and leaves out a word with no letter or digit", () => {
    expect(tsQueryWords("one\u{3000}pie")).toEqual(["one", "pie"]);
    expect(tsQueryWords("dune \u{301} \u{200d}")).toEqual(["dune"]);
  });

  it("is empty when nothing is left", () => {
    expect(tsQueryWords("")).toEqual([]);
    expect(tsQueryWords("!!! ???")).toEqual([]);
  });
});
