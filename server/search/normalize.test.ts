import { describe, expect, it } from "vitest";

import {
  localQueryForms,
  mediaKindsOf,
  normalizeQuery,
  providerQuery,
  fitQuery,
  queryMaxLength,
  queryTooLong,
  queryTooShort,
  searchTypeOf,
  similarity,
  withoutInvisible,
  withoutOptionalMarks,
} from "./normalize";

describe("a query with characters that draw nothing (SAG-189)", () => {
  // A zero width space, a word joiner, a byte order mark, a soft hyphen, a control and a
  // direction mark.
  const invisible = [
    "\u200b",
    "\u2060",
    "\ufeff",
    "\u00ad",
    "\u0001",
    "\u200e",
  ];

  it.each(
    invisible.map((character) => [
      (character.codePointAt(0) ?? 0)
        .toString(16)
        .toUpperCase()
        .padStart(4, "0"),
      character,
    ]),
  )(
    "is the same search, question to the providers and answer kept with U+%s",
    (_code, character) => {
      const query = `du${character}ne${character}`;

      expect(normalizeQuery(query)).toBe(normalizeQuery("dune"));
      expect(providerQuery(query)).toBe(providerQuery("dune"));
      expect(localQueryForms(query)).toEqual(localQueryForms("dune"));
    },
  );

  it("turns a tab, a new line or another separator into a space", () => {
    expect(withoutInvisible("dune\tpart\ntwo")).toBe("dune part two");
    expect(normalizeQuery("dune\u0085part two")).toBe("dune part two");
  });

  it("keeps a joiner a word needs: between Persian letters, and at the end of a Malayalam word", () => {
    // Persian "می\u200cخواهم": the non-joiner is part of the word (SAG-286).
    const persian = "می\u200cخواهم";
    // Malayalam "അവന്\u200d": a consonant, the virama and a joiner at the end of the word.
    const malayalam = "അവന്\u200d";

    expect(withoutInvisible(persian)).toBe(persian);
    expect(normalizeQuery(persian)).toContain("\u200c");
    expect(withoutInvisible(malayalam)).toBe(malayalam);
    expect(providerQuery(malayalam)).toContain("\u200d");
  });

  it("keeps the joiners inside an emoji", () => {
    const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";

    expect(withoutInvisible(family)).toBe(family);
  });

  it("drops a joiner a word does not need: at the start, after a space, a digit or a Latin letter", () => {
    expect(withoutInvisible("\u200cdune\u200d")).toBe("dune");
    expect(withoutInvisible("du\u200dne")).toBe("dune");
    expect(withoutInvisible("dune \u200d 2\u200c")).toBe("dune  2");
    expect(providerQuery("du\u200dne")).toBe(providerQuery("dune"));
  });

  it("keeps the signs of Arabic numbers, which are drawn", () => {
    expect(withoutInvisible("؀١")).toBe("؀١");
  });
});

describe("the length of a query (SAG-189)", () => {
  // One U+FDFA becomes eighteen characters in NFKC.
  const ligature = "ﷺ";

  it("counts the query as the search uses it, not only as typed", () => {
    expect(normalizeQuery(ligature)).toHaveLength(18);
    expect(queryTooLong(ligature.repeat(6))).toBe(true);
    expect(queryTooLong(ligature.repeat(5))).toBe(false);
  });

  it("refuses a typed query over the limit, and takes one at it", () => {
    expect(queryTooLong("x".repeat(queryMaxLength + 1))).toBe(true);
    expect(queryTooLong("x".repeat(queryMaxLength))).toBe(false);
  });

  it("counts the text as typed with everything in it, before normalizing any of it", () => {
    expect(queryTooLong(`dune${"\u200b".repeat(queryMaxLength)}`)).toBe(true);
    expect(queryTooLong(`dune${"\u200b".repeat(10)}`)).toBe(false);
  });

  it("is too short with fewer letters than the minimum once normalized, invisible ones aside", () => {
    expect(queryTooShort("\u200b\u200b")).toBe(true);
    expect(queryTooShort("a\u200b")).toBe(true);
    expect(queryTooShort("du")).toBe(false);
  });

  it("cuts a query to the longest start the search takes, in whole characters", () => {
    expect(fitQuery(ligature.repeat(10))).toBe(ligature.repeat(5));
    expect(fitQuery(`${"x".repeat(queryMaxLength)}\u{1f600}`)).toBe(
      "x".repeat(queryMaxLength),
    );
    expect(fitQuery("  dune  ")).toBe("dune");
  });
});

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

describe("searchTypeOf", () => {
  it("accepts the types we search and nothing else", () => {
    expect(searchTypeOf("anime")).toBe("anime");
    for (const bad of ["custom", "", "ANIME", null]) {
      expect(searchTypeOf(bad)).toBeUndefined();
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
