import { describe, expect, it } from "vitest";

import {
  cleanLine,
  cleanLongText,
  countCharacters,
  providerLineOrNull,
  providerTextOrNull,
  repairProviderLine,
  typedText,
  withNewLines,
} from "./form-text";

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

// The characters nobody sees are written as escapes, so a reader can see them.
const both = [
  ["a line", cleanLine],
  ["a long text", cleanLongText],
] as const;

describe.each(both)("cleaning %s (SAG-191)", (_name, clean) => {
  it("keeps accents, emoji and letters from other scripts", () => {
    expect(clean("Ana María \u{1F338} 田中")).toBe("Ana María \u{1F338} 田中");
  });

  it.each([
    ["a family", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"],
    ["a rainbow flag", "\u{1F3F3}\uFE0F\u200D\u{1F308}"],
    ["a skin tone", "\u{1F468}\u{1F3FD}\u200D\u{1F4BB}"],
    ["a hair style", "\u{1F468}\u200D\u{1F9B0}"],
    ["a sign after the joiner", "\u{1F9D1}\u200D⚕\uFE0F"],
    ["a heart on fire", "❤\uFE0F\u200D\u{1F525}"],
    ["a flag of tags", "\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}"],
  ])("keeps the emoji of %s whole", (_emoji, emoji) => {
    expect(clean(emoji)).toBe(emoji);
  });

  it("removes control codes", () => {
    expect(clean("a\u0000b\u0007c\u007Fd\u0085e\u001Ff")).toBe("abcdef");
  });

  it("removes characters that reverse text or hide in it", () => {
    expect(clean("a\u202Eb\u202Ac\u2066d\u2069e\u200Bf\u2060g\uFEFFh")).toBe(
      "abcdefgh",
    );
  });

  it("removes half of a surrogate pair and keeps a whole one", () => {
    expect(clean("a\uD800b\uDFFFc🎬")).toBe("abc\u{1F3AC}");
  });

  it("trims", () => {
    expect(clean("  a  b  ")).toBe("a  b");
  });

  it.each([
    "",
    "   ",
    "\u200B\u2060",
    "\u200D\u200C",
    "\u3164",
    "\u2800",
    "\u00AD \u200E",
    "\u0301",
  ])("answers empty for %j, which shows nothing", (text) => {
    expect(clean(text)).toBe("");
  });

  it("keeps what cannot be seen when something else can", () => {
    expect(clean("a\u200Eb")).toBe("a\u200Eb");
  });
});

describe("a title or a creator that a catalog sends (SAG-285)", () => {
  it("makes a space of every control code, so two words stay two", () => {
    expect(providerLineOrNull("a\u{0}b\tc\nd\u{96}e\u{1F}f")).toBe(
      "a b c d e f",
    );
  });

  it.each([
    ["a new line of two codes", "Blue\r\nGarden"],
    ["spaces beside them", "Blue \u{0} \t Garden"],
  ])("makes one space of %s", (_what, text) => {
    expect(providerLineOrNull(text)).toBe("Blue Garden");
  });

  it("keeps the spacing that has no control code beside it", () => {
    expect(providerLineOrNull("Blue   Garden")).toBe("Blue   Garden");
    expect(providerLineOrNull("Blue   Garden\u{0}Two")).toBe(
      "Blue   Garden Two",
    );
  });

  it.each([
    ["half of a surrogate pair", "a\u{D800}b\u{DFFF}c"],
    ["the two direction overrides", "a\u{202D}b\u{202E}c"],
    ["the word joiner and the byte order mark", "a\u{2060}b\u{FEFF}c"],
  ])("takes out %s", (_what, text) => {
    expect(providerLineOrNull(text)).toBe("abc");
  });

  it.each([
    ["at the start", "\u{200B}ab", "ab"],
    ["at the end", "ab\u{200B}", "ab"],
    ["before a space", "a\u{200B} b", "a b"],
    ["after a space", "a \u{200B}b", "a b"],
    ["beside a sign", "23\u{200B}/69", "23/69"],
    ["twice between two words", "a\u{200B}\u{200B}b", "ab"],
  ])("takes out a zero width space %s", (_where, text, cleaned) => {
    expect(providerLineOrNull(text)).toBe(cleaned);
  });

  it.each([
    ["a zero width space between two words", "ទីង\u{200B}តា"],
    ["a zero width space between a mark and a letter", "ที่\u{200B}นี่"],
    ["a Persian non-joiner", "بچه\u{200C}های آسمان"],
    ["a joiner of Malayalam", "നാടോടികള്\u{200D}"],
    ["a direction embedding", "\u{202B}عصبانی نیستم!\u{202C}"],
    ["a direction isolate", "\u{2067}השמצה\u{2069}"],
    ["accents, kanji and emoji", "Ñandú 進撃の巨人 \u{1F468}\u{200D}\u{1F469}"],
  ])("keeps %s", (_what, text) => {
    expect(providerLineOrNull(text)).toBe(text);
  });

  it.each([
    undefined,
    null,
    "",
    "  ",
    "\u{0}",
    "\u{200B}\u{FEFF}",
    "\u{200C}\u{200D}",
    "\u{3164}",
  ])("is null for %j, which shows nothing", (text) => {
    expect(providerLineOrNull(text)).toBeNull();
  });

  it("says the same when it is asked again", () => {
    const once = providerLineOrNull(
      "\u{D800}a\u{2060}\u{200B}b\u{0}\u{200B}c ",
    );
    expect(providerLineOrNull(once)).toBe(once);
  });

  it("keeps what is not drawn when the line is only repaired", () => {
    expect(repairProviderLine(" \u{3164}\u{0} ")).toBe("\u{3164}");
  });
});

describe("a synopsis that a catalog sends (SAG-285)", () => {
  it("is cleaned as a long text, with its lines", () => {
    expect(providerTextOrNull("a\u{0}\r\n\r\nb\u{D800}\u{202E} ")).toBe(
      "a\n\nb",
    );
  });

  it.each([undefined, null, "", "\u{200B}\n\u{0}"])(
    "is null for %j",
    (text) => {
      expect(providerTextOrNull(text)).toBeNull();
    },
  );
});

describe("what a line and a long text do differently (SAG-191)", () => {
  it("makes a line of one line, and keeps the lines of a long text", () => {
    expect(cleanLine("a\nb\tc\rd")).toBe("a b c d");
    expect(cleanLongText("a\r\nb\tc\rd")).toBe("a\nb\tc\nd");
  });

  it.each([
    ["between letters", "a\u200Db\u200Cc", "abc"],
    ["after the last emoji", "\u{1F468}\u200D", "\u{1F468}"],
    ["between a letter and an emoji", "a\u200D\u{1F469}", "a\u{1F469}"],
    ["between an emoji and a letter", "\u{1F468}\u200Da", "\u{1F468}a"],
    [
      "of the other kind between emoji",
      "\u{1F468}\u200C\u{1F469}",
      "\u{1F468}\u{1F469}",
    ],
  ])("takes a joiner %s out of a line", (_where, text, cleaned) => {
    expect(cleanLine(text)).toBe(cleaned);
  });

  it("keeps the joiner of an emoji when something removed stood beside it", () => {
    expect(cleanLine("\u{1F468}\u200B\u200D\u{1F469}")).toBe(
      "\u{1F468}\u200D\u{1F469}",
    );
  });

  it.each([
    ["a soft hyphen", "ad\u00ADmin", "admin"],
    ["a combining grapheme joiner", "a\u034Fb", "ab"],
    ["a Hangul filler between letters", "x\u3164y\uFFA0z\u115F", "xyz"],
    ["a variation selector after a letter", "A\uFE0F", "A"],
    ["a selector of ideographs after a letter", "a\u{E0100}", "a"],
    ["a tag outside a flag", "a\u{E0067}", "a"],
    ["a Mongolian selector after a Latin letter", "a\u180B", "a"],
    ["the Mongolian vowel separator after a Latin letter", "a\u180Eb", "ab"],
  ])(
    "takes %s out of a line, so two names cannot differ by it (SAG-192)",
    (_what, text, cleaned) => {
      expect(cleanLine(text)).toBe(cleaned);
    },
  );

  it.each([
    ["the colored form of an emoji", "\u2764\uFE0F"],
    ["a keycap", "1\uFE0F\u20E3"],
    ["the form of an ideograph", "\u845B\u{E0100}"],
    [
      "the flag of Scotland",
      "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
    ],
    ["a Mongolian variation selector", "\u1820\u180B"],
    ["the Mongolian vowel separator", "\u182A\u180E\u1820"],
    ["the direction marks", "\u05D0\u200F 2\u200E\u061C"],
  ])(
    "keeps in a line what changes the drawing: %s (SAG-192)",
    (_what, text) => {
      expect(cleanLine(text)).toBe(text);
    },
  );

  it("keeps both joiners of a long text, which some languages are written with", () => {
    // A Persian word with a non-joiner, and Devanagari letters with a joiner.
    const text = "می\u200Cخ क्\u200Dष";
    expect(cleanLongText(text)).toBe(text);
  });
});
