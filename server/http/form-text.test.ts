import { describe, expect, it } from "vitest";

import { countCharacters, typedText, withNewLines } from "./form-text";

describe("the long texts of the forms (SAG-175)", () => {
  it("writes every kind of new line as one", () => {
    expect(withNewLines("a\r\nb\rc\nd\r\n\r\ne")).toBe("a\nb\nc\nd\n\ne");
  });

  it("counts characters as the database does: an emoji is one", () => {
    expect(countCharacters("a\n🎬あ")).toBe(4);
  });

  it("gives back at most so many characters, never half of one", () => {
    expect(typedText("a\r\nb", 3)).toBe("a\nb");
    expect(typedText("ab🎬cd", 3)).toBe("ab🎬");
    expect(typedText("  a  ", 10)).toBe("  a  ");
  });
});
