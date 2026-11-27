import { describe, expect, it } from "vitest";

import {
  localQueryForms,
  mediaKindsOf,
  normalizeQuery,
  providerQuery,
  searchTypeSchema,
  similarity,
  withoutOptionalMarks,
} from "./normalize";

describe("normalizeQuery", () => {
  it("lowercases, removes accents and tidies spaces", () => {
    expect(normalizeQuery("  Pokémon   GO ")).toBe("pokemon go");
    expect(normalizeQuery("Ñandú")).toBe("nandu");
  });

  it("applies the compatibility form: full-width letters become plain ones", () => {
    expect(normalizeQuery("Ｄｕｎｅ １９８４")).toBe("dune 1984");
  });

  it("keeps letters of other scripts", () => {
    expect(normalizeQuery("進撃の巨人")).toBe("進撃の巨人");
  });

  it.each([
    "ガンダム",
    "ドラゴンボール",
    "원피스",
    "ผีเสื้อ",
    "दंगल",
    "বাংলা",
    "தமிழ்",
    "мой йод",
    "مُحَمَّد",
    "أحلام",
    "שָׁלוֹם",
  ])(
    "keeps the marks that are part of a letter or a word: %s (SAG-286)",
    (text) => {
      expect(normalizeQuery(text)).toBe(text.normalize("NFC"));
    },
  );

  it("puts a text typed in separate letters together", () => {
    for (const text of ["원피스", "ドラゴンボール", "йод"]) {
      expect(normalizeQuery(text.normalize("NFD"))).toBe(text.normalize("NFC"));
    }
  });

  it("ignores the accents that the database ignores: Greek, ё and a stress mark", () => {
    expect(normalizeQuery("Κυνόδοντας")).toBe("κυνοδοντας");
    expect(normalizeQuery("Ёлки")).toBe("елки");
    expect(normalizeQuery("коло\u{301}дец")).toBe("колодец");
    // The dots of "ї" are part of the Ukrainian letter.
    expect(normalizeQuery("їжак")).toBe("їжак");
  });

  it("is empty for empty or blank text, and for an accent on its own", () => {
    expect(normalizeQuery("")).toBe("");
    expect(normalizeQuery(" \t\n ")).toBe("");
    expect(normalizeQuery("\u{301}")).toBe("");
  });
});

describe("withoutOptionalMarks", () => {
  it("takes out the Arabic and Hebrew marks, and no others", () => {
    expect(withoutOptionalMarks("مُحَمَّد")).toBe("محمد");
    expect(withoutOptionalMarks("أحلام")).toBe("احلام");
    expect(withoutOptionalMarks("שָׁלוֹם")).toBe("שלום");
    expect(withoutOptionalMarks("ドラゴン दंगल")).toBe("ドラゴン दंगल");
  });
});

describe("providerQuery", () => {
  it.each([
    ["  Pokémon   GO ", "pokemon go"],
    ["Ñandú Straße Łódź", "nandu straße łodz"],
    ["İstanbul", "istanbul"],
    ["Ｄｕｎｅ １９８４", "dune 1984"],
  ])("sends a query in Latin letters as before: %s", (typed, expected) => {
    expect(providerQuery(typed)).toBe(expected);
  });

  it.each([
    ["ΚΥΝΌΔΟΝΤΑΣ", "κυνόδοντας"],
    ["Ёлки", "ёлки"],
    ["ドラゴンボール", "ドラゴンボール"],
    // NFKC would write this Thai vowel as two signs, and TMDB then finds nothing.
    ["น้ำตาล", "น้ำตาล"],
    ["Pokémon　ガンダム", "pokemon ガンダム"],
  ])("keeps the marks of other writing systems: %s", (typed, expected) => {
    expect(providerQuery(typed)).toBe(expected);
  });

  it("puts a text typed in separate letters together", () => {
    expect(providerQuery("원피스".normalize("NFD"))).toBe("원피스");
  });

  it.each([
    // A Bengali and a Devanagari letter that NFC writes as two signs: TMDB holds either one.
    "\u{9df}\u{9be}",
    "\u{958}\u{93e}",
    "\u{9af}\u{9bc}\u{9be}",
    "\u{915}\u{93c}\u{93e}",
  ])("leaves each letter written as it was typed", (typed) => {
    expect(providerQuery(typed)).toBe(typed);
  });

  it.each([
    ["half width kana", "ﾄﾞﾗｺﾞﾝ", "ドラゴン"],
    ["full width letters and digits", "呪術廻戦　Ｚ０", "呪術廻戦 z0"],
    ["a shaped Arabic letter", "\u{fe8d}", "\u{627}"],
  ])("makes the drawn form plain: %s", (_, typed, expected) => {
    expect(providerQuery(typed)).toBe(expected);
  });

  it("drops the selector of an emoji, which is not part of the word", () => {
    expect(providerQuery("love\u{2764}\u{fe0f}")).toBe("love\u{2764}");
    expect(normalizeQuery("love\u{2764}\u{fe0f}")).toBe("love\u{2764}");
    expect([...normalizeQuery("\u{2764}\u{fe0f}")]).toHaveLength(1);
  });
});

describe("localQueryForms", () => {
  it("looks for one form when the database folds the rest itself", () => {
    expect(localQueryForms("  Amélie ")).toEqual(["amelie"]);
    expect(localQueryForms("Dune")).toEqual(["dune"]);
  });

  it("adds the typed text when NFKC or the spaces change it", () => {
    expect(localQueryForms("Dune  Part")).toEqual(["dune part", "Dune  Part"]);
    expect(localQueryForms("Ｄｕｎｅ")).toEqual(["dune", "Ｄｕｎｅ"]);
  });

  it("adds the decomposed form, for a title stored that way", () => {
    expect(localQueryForms("원피스")).toEqual([
      "원피스",
      "원피스".normalize("NFD"),
    ]);
  });

  it("keeps a letter that NFC itself would rewrite", () => {
    // U+09DF is one letter that NFC writes as two signs, and a title may hold either.
    const typed = "\u{9df}\u{9be}";

    expect(localQueryForms(typed)).toContain(typed);
    expect(localQueryForms(typed)).toContain(typed.normalize("NFC"));
  });

  it("adds the text without Arabic and Hebrew marks", () => {
    expect(localQueryForms("أحلام")).toContain("احلام");
    expect(localQueryForms("שָׁלוֹם")).toContain("שלום");
  });

  it("adds the text without joiners", () => {
    expect(localQueryForms("می\u{200c}خوا")).toContain("میخوا");
  });

  it("is empty when there is nothing to look for", () => {
    expect(localQueryForms("   ")).toEqual([]);
    expect(localQueryForms("\u{301}")).toEqual([]);
  });
});

describe("searchTypeSchema", () => {
  it("accepts the types we search and nothing else", () => {
    expect(searchTypeSchema.safeParse("anime").success).toBe(true);
    for (const bad of ["custom", "", "ANIME", null]) {
      expect(searchTypeSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("lists every type when none is chosen", () => {
    expect(mediaKindsOf(undefined)).toEqual([
      "anime",
      "movie",
      "series",
      "book",
      "manga",
    ]);
    expect(mediaKindsOf("movie")).toEqual(["movie"]);
  });
});

describe("similarity", () => {
  it("is 1 for the same text and 0 for texts with nothing in common", () => {
    expect(similarity("dune", "dune")).toBe(1);
    expect(similarity("dune", "xyz")).toBe(0);
  });

  it("is higher for a closer text", () => {
    expect(similarity("pokemon", "pokemn")).toBeGreaterThan(
      similarity("pokemon", "digimon"),
    );
  });

  it("is 0 when either side is empty", () => {
    expect(similarity("", "dune")).toBe(0);
    expect(similarity("dune", "")).toBe(0);
  });
});
