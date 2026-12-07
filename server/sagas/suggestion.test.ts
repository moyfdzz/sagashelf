import { describe, expect, it } from "vitest";

import {
  suggestionDecisionSchema,
  suggestionFormSchema,
  suggestionRefusal,
} from "./suggestion-schema";
import {
  asSuggestionDecisionError,
  asSuggestionDecisionNotice,
  asSuggestionNotice,
  maxSuggestedWork,
  maxSuggestionNote,
} from "./suggestion-values";
import { wikidataItem } from "./wikidata-item";

describe("wikidataItem", () => {
  it("reads an item written alone or as its address, in any case", () => {
    for (const [work, item] of [
      ["Q190192", "Q190192"],
      ["  q42 ", "Q42"],
      ["https://www.wikidata.org/wiki/Q190192", "Q190192"],
      ["http://wikidata.org/wiki/Q1", "Q1"],
      ["https://m.wikidata.org/wiki/Q7?uselang=es", "Q7"],
      ["www.wikidata.org/entity/Q8/", "Q8"],
      ["https://www.wikidata.org/wiki/Q123456789012", "Q123456789012"],
    ] as const) {
      expect(wikidataItem(work), work).toBe(item);
    }
  });

  it("takes a title as a title, even one with a Q and digits", () => {
    for (const work of [
      "Dune Messiah",
      "Q2 de Kung Fu",
      "Q",
      "Q1234567890123",
      "https://example.com/wiki/Q42",
      "https://www.wikidata.org/wiki/Property:P31",
      "wikidata.org/wiki/Q42 and more",
    ]) {
      expect(wikidataItem(work), work).toBeNull();
    }
  });
});

describe("the notices", () => {
  it("take only the words they know", () => {
    expect(asSuggestionNotice("sent")).toBe("sent");
    expect(asSuggestionNotice("limit")).toBe("limit");
    expect(asSuggestionNotice("<b>")).toBeNull();
    expect(asSuggestionNotice(null)).toBeNull();
    expect(asSuggestionDecisionNotice("already_there")).toBe("already_there");
    expect(asSuggestionDecisionNotice("sent")).toBeNull();
    expect(asSuggestionDecisionError("invalid_qid")).toBe("invalid_qid");
    expect(asSuggestionDecisionError("nope")).toBeNull();
  });
});

describe("suggestionFormSchema", () => {
  it("cleans the work as one line and the note as a long text, counting an emoji as one", () => {
    const parsed = suggestionFormSchema.parse({
      work: "  Dune\nMessiah  ",
      note: "First line\r\nsecond",
    });
    expect(parsed).toEqual({
      work: "Dune Messiah",
      note: "First line\nsecond",
    });

    expect(
      suggestionFormSchema.safeParse({
        work: "😀".repeat(maxSuggestedWork),
        note: "😀".repeat(maxSuggestionNote),
      }).success,
    ).toBe(true);
  });

  it("refuses a field it does not know", () => {
    expect(
      suggestionFormSchema.safeParse({ work: "Dune", authorId: "someone" })
        .success,
    ).toBe(false);
  });
});

describe("suggestionRefusal", () => {
  const refuse = (fields: Record<string, string>) => {
    const parsed = suggestionFormSchema.safeParse(fields);
    if (parsed.success) throw new Error("It was not refused");
    return suggestionRefusal(parsed.error, fields);
  };

  it("names the field that failed and gives back what was typed, whole", () => {
    const longWork = "w".repeat(maxSuggestedWork + 1);
    const longNote = "n".repeat(maxSuggestionNote + 1);

    expect(refuse({ work: " ​ ", note: "kept" })).toEqual({
      error: "work_required",
      values: { work: " ​ ", note: "kept" },
    });
    expect(refuse({ work: longWork })).toEqual({
      error: "work_too_long",
      values: { work: longWork, note: "" },
    });
    expect(refuse({ work: "Dune", note: `${longNote}\r\n` })).toEqual({
      error: "note_too_long",
      values: { work: "Dune", note: `${longNote}\n` },
    });
  });

  it("calls anything else a bad request", () => {
    expect(refuse({ work: "Dune", extra: "x" }).error).toBe("invalid_request");
  });
});

describe("suggestionDecisionSchema", () => {
  const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

  it("accepts with an item, written alone or as its address", () => {
    expect(
      suggestionDecisionSchema.parse({
        id,
        decision: "accept",
        qid: "https://www.wikidata.org/wiki/q42",
      }),
    ).toEqual({ id, decision: "accept", qid: "Q42" });
    expect(
      suggestionDecisionSchema.safeParse({ id, decision: "accept", qid: "" })
        .success,
    ).toBe(false);
    expect(
      suggestionDecisionSchema.safeParse({ id, decision: "accept" }).success,
    ).toBe(false);
  });

  it("rejects with or without the field of the item, and refuses anything else", () => {
    expect(
      suggestionDecisionSchema.safeParse({ id, decision: "reject", qid: "" })
        .success,
    ).toBe(true);
    expect(
      suggestionDecisionSchema.safeParse({ id, decision: "reject" }).success,
    ).toBe(true);
    expect(
      suggestionDecisionSchema.safeParse({ id: "1", decision: "reject" })
        .success,
    ).toBe(false);
    expect(
      suggestionDecisionSchema.safeParse({ id, decision: "delete" }).success,
    ).toBe(false);
  });
});
