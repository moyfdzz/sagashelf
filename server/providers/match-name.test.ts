import { describe, expect, it } from "vitest";

import { sameName, surnameOf } from "./match-name";

describe("sameName (SAG-52)", () => {
  it("sets accents, capitals and spacing aside", () => {
    expect(sameName("  El  Origen ", "el origen")).toBe(true);
    expect(sameName("Amélie", "AMELIE")).toBe(true);
    expect(sameName("Dune", "Dune Part Two")).toBe(false);
  });

  it("never takes two empty names, or two of marks only, for the same", () => {
    expect(sameName("", "")).toBe(false);
    expect(sameName(" ", "")).toBe(false);
    expect(sameName("\u0301", "\u0300")).toBe(false);
  });
});

describe("surnameOf (SAG-297)", () => {
  it("reads the last word of a name, however the initials are written", () => {
    expect(surnameOf("J.R.R. Tolkien")).toBe("tolkien");
    expect(surnameOf("J. R. R. Tolkien")).toBe("tolkien");
    expect(surnameOf("Gabriel García Márquez")).toBe("marquez");
    expect(surnameOf("  Saint-Exupéry ")).toBe("exupery");
  });

  it("has none for a name with no letters or digits", () => {
    expect(surnameOf("")).toBeNull();
    expect(surnameOf(" .- ")).toBeNull();
  });
});
