import { describe, expect, it } from "vitest";

import { toTsQuery } from "./search-local";

describe("toTsQuery", () => {
  it("requires every word and lets the last one be unfinished", () => {
    expect(toTsQuery("one pie")).toBe("one & pie:*");
    expect(toTsQuery("dune")).toBe("dune:*");
  });

  it("keeps only letters and digits, so the text cannot add operators", () => {
    expect(toTsQuery("a | b & !c")).toBe("a & b & c:*");
    expect(toTsQuery("dune:*) | (x")).toBe("dune & x:*");
    expect(toTsQuery("'; drop table users; --")).toBe("drop & table & users:*");
  });

  it("keeps words of other scripts", () => {
    expect(toTsQuery("進撃の巨人")).toBe("進撃の巨人:*");
  });

  it("keeps the marks and joiners that words are written with (SAG-286)", () => {
    expect(toTsQuery("दंगल ผีเสื้อ")).toBe("दंगल & ผีเสื้อ:*");
    expect(toTsQuery("می\u{200c}خواهم")).toBe("می\u{200c}خواهم:*");
  });

  it("splits on any space, and leaves out a word with no letter or digit", () => {
    expect(toTsQuery("one\u{3000}pie")).toBe("one & pie:*");
    expect(toTsQuery("dune \u{301} \u{200d}")).toBe("dune:*");
  });

  it("is empty when nothing is left", () => {
    expect(toTsQuery("")).toBe("");
    expect(toTsQuery("!!! ???")).toBe("");
  });
});
