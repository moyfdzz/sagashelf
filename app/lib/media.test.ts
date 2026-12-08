import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";

import { resources } from "~/locales";
import { readingContext, titleSummary } from "./media";

describe("readingContext", () => {
  it("says read for books and manga", () => {
    expect(readingContext("book")).toBe("read");
    expect(readingContext("manga")).toBe("read");
  });

  it("keeps the watched wording for everything else", () => {
    for (const type of ["anime", "series", "movie"]) {
      expect(readingContext(type)).toBeUndefined();
    }
  });
});

describe("titleSummary (SAG-328)", () => {
  async function tFor(locale: "es" | "en") {
    const i18n = createInstance();
    await i18n.init({
      resources,
      lng: locale,
      fallbackLng: "es",
      interpolation: { escapeValue: false },
    });
    return i18n.t;
  }

  it("says the type, the year and the creators in the language of the page", async () => {
    const title = {
      type: "movie" as const,
      year: 2021,
      creators: ["Denis Villeneuve"],
    };

    expect(titleSummary(await tFor("es"), "es", title)).toBe(
      "Película de 2021, de Denis Villeneuve.",
    );
    expect(titleSummary(await tFor("en"), "en", title)).toBe(
      "Movie from 2021, by Denis Villeneuve.",
    );
  });

  it("leaves out what the title lacks", async () => {
    const es = await tFor("es");
    const en = await tFor("en");

    expect(
      titleSummary(es, "es", { type: "book", year: 1965, creators: [] }),
    ).toBe("Libro de 1965.");
    expect(
      titleSummary(en, "en", {
        type: "manga",
        year: null,
        creators: ["Eiichiro Oda"],
      }),
    ).toBe("Manga by Eiichiro Oda.");
    expect(
      titleSummary(es, "es", { type: "series", year: null, creators: [] }),
    ).toBe("Serie.");
    // A blank name is no creator.
    expect(
      titleSummary(es, "es", { type: "series", year: null, creators: [" "] }),
    ).toBe("Serie.");
    expect(
      titleSummary(en, "en", {
        type: "anime",
        year: 2008,
        creators: ["", "Ana"],
      }),
    ).toBe("Anime from 2008, by Ana.");
  });

  it("names at most three creators, joined as the language joins a list", async () => {
    const title = {
      type: "series" as const,
      year: 2008,
      creators: ["Ana", "Beto", "Carla", "Dani"],
    };

    expect(titleSummary(await tFor("es"), "es", title)).toBe(
      "Serie de 2008, de Ana, Beto y Carla.",
    );
    expect(titleSummary(await tFor("en"), "en", title)).toBe(
      "Series from 2008, by Ana, Beto, and Carla.",
    );
  });
});
