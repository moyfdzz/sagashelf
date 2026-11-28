import { describe, expect, it } from "vitest";

import { matchedOtherTitle } from "./other-title";

const insideOut = {
  title: "Intensa-Mente",
  originalTitle: "Inside Out",
  titles: { es: "Intensa-Mente", en: "Inside Out" },
};

const moneyHeist = {
  title: "Money Heist",
  originalTitle: "La casa de papel",
  titles: { es: "La casa de papel", en: "Money Heist" },
};

const spiritedAway = {
  title: "El viaje de Chihiro",
  originalTitle: "千と千尋の神隠し",
  titles: { es: "El viaje de Chihiro", en: "Spirited Away" },
};

describe("matchedOtherTitle (SAG-49)", () => {
  it("names the title of the other language when the query matched it", () => {
    expect(matchedOtherTitle("spirited away", "es", spiritedAway)).toEqual({
      text: "Spirited Away",
      lang: "en",
    });
    expect(
      matchedOtherTitle("El viaje de Chihiro", "en", {
        ...spiritedAway,
        title: "Spirited Away",
      }),
    ).toEqual({ text: "El viaje de Chihiro", lang: "es" });
  });

  it("finds it from the start of its words, with no accents or capitals", () => {
    expect(matchedOtherTitle("SPIRITED aw", "es", spiritedAway)).toMatchObject({
      text: "Spirited Away",
    });
    expect(
      matchedOtherTitle("viaje chihíro", "en", {
        ...spiritedAway,
        title: "Spirited Away",
      }),
    ).toMatchObject({ text: "El viaje de Chihiro" });
  });

  it("finds it with a typo, by similarity", () => {
    expect(matchedOtherTitle("spirted away", "es", spiritedAway)).toMatchObject(
      { text: "Spirited Away" },
    );
  });

  it("says nothing when the title shown matched", () => {
    expect(matchedOtherTitle("chihiro", "es", spiritedAway)).toBeNull();
    expect(matchedOtherTitle("money", "en", moneyHeist)).toBeNull();
  });

  it("says nothing when the name is the original title, already shown under the title", () => {
    expect(matchedOtherTitle("inside out", "es", insideOut)).toBeNull();
    expect(matchedOtherTitle("la casa de papel", "en", moneyHeist)).toBeNull();
  });

  it("says nothing when both languages share the name", () => {
    expect(
      matchedOtherTitle("breaking", "es", {
        title: "Breaking Bad",
        originalTitle: null,
        titles: { es: "Breaking Bad", en: "Breaking  bad" },
      }),
    ).toBeNull();
  });

  it("says nothing without a name in the other language", () => {
    expect(
      matchedOtherTitle("spirited", "es", { ...spiritedAway, titles: {} }),
    ).toBeNull();
    expect(
      matchedOtherTitle("spirited", "es", {
        ...spiritedAway,
        titles: { en: "  " },
      }),
    ).toBeNull();
  });

  it("never names an empty name, even for a query that is empty once compared", () => {
    expect(
      matchedOtherTitle("   ", "es", {
        title: "Tu nombre",
        originalTitle: "Kimi no Na wa",
        titles: {},
      }),
    ).toBeNull();
  });

  it("says nothing when the other name only looks a little like the query", () => {
    expect(
      matchedOtherTitle("pirit", "es", {
        title: "Zzz",
        originalTitle: null,
        titles: { en: "Spirited Away" },
      }),
    ).toBeNull();
  });

  it("names it when its words start the words of a long name that is barely similar", () => {
    expect(
      matchedOtherTitle("lord ring", "es", {
        title: "El señor de los anillos: La comunidad del anillo",
        originalTitle: null,
        titles: { en: "The Lord of the Rings: The Fellowship of the Ring" },
      }),
    ).toMatchObject({ lang: "en" });
  });

  it("names it when it is the exact text and the title shown only starts with it", () => {
    expect(
      matchedOtherTitle("star wars", "es", {
        title: "Star Wars: La guerra de las galaxias",
        originalTitle: null,
        titles: { en: "Star Wars" },
      }),
    ).toEqual({ text: "Star Wars", lang: "en" });
  });

  it("says nothing when the original title matches better than the other name", () => {
    expect(
      matchedOtherTitle("kimi no na wa", "es", {
        title: "Tu nombre",
        originalTitle: "Kimi no Na wa",
        titles: { en: "Kimi no Na wa (Your Name)" },
      }),
    ).toBeNull();
  });

  it("says nothing when the title shown matches as well as the other name", () => {
    expect(
      matchedOtherTitle("star", "en", {
        title: "Star Wars",
        originalTitle: null,
        titles: { es: "Star Wars: La guerra de las galaxias" },
      }),
    ).toBeNull();
  });
});
