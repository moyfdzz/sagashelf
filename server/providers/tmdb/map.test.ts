import { describe, expect, it } from "vitest";

import {
  attackOnTitan,
  breakingBad,
  matrix,
  rickAndMorty,
  yourName,
} from "../../testing/tmdb";
import {
  classify,
  genresOf,
  mapParts,
  mapTitle,
  parseExternalId,
  toExternalId,
} from "./map";

describe("classify", () => {
  it("calls an animated series made in Japan anime", () => {
    expect(classify("tv", attackOnTitan)).toBe("anime");
  });

  it("calls an animated movie in Japanese anime", () => {
    expect(classify("movie", yourName)).toBe("anime");
  });

  it("does not call an animated series made elsewhere anime", () => {
    expect(classify("tv", rickAndMorty)).toBe("series");
  });

  it("does not call a live-action Japanese title anime", () => {
    expect(
      classify("tv", { id: 1, genre_ids: [18], origin_country: ["JP"] }),
    ).toBe("series");
  });

  it("reads the genres of a detail response too", () => {
    expect(
      classify("tv", {
        id: 1,
        genres: [{ id: 16 }],
        origin_country: ["JP"],
      }),
    ).toBe("anime");
  });

  it("keeps movies and series apart otherwise", () => {
    expect(classify("movie", matrix)).toBe("movie");
    expect(classify("tv", breakingBad)).toBe("series");
  });
});

describe("external ids", () => {
  it("keeps the kind, because a movie and a series can share a number", () => {
    expect(toExternalId("movie", 603)).toBe("movie/603");
    expect(toExternalId("tv", 603)).toBe("tv/603");
  });

  it("reads them back and refuses anything else", () => {
    expect(parseExternalId("tv/1396")).toEqual({ kind: "tv", id: 1396 });
    expect(parseExternalId("movie/603")).toEqual({ kind: "movie", id: 603 });
    for (const bad of ["603", "person/1", "tv/", "tv/1/2", "tv/abc", "../x"]) {
      expect(parseExternalId(bad)).toBeNull();
    }
  });
});

describe("mapTitle", () => {
  it("maps a movie in the language that was asked for", () => {
    expect(mapTitle("movie", matrix, "es")).toEqual({
      type: "movie",
      title: "Matrix",
      originalTitle: "The Matrix",
      year: 1999,
      synopsis: { es: "Un programador descubre la verdad sobre su mundo." },
      imageUrl: "https://image.tmdb.org/t/p/w500/matrix.jpg",
      status: "unknown",
      popularity: 85.5,
      genres: ["action", "sci_fi"],
      externalId: { provider: "tmdb", id: "movie/603" },
    });
  });

  it("reads the genres from the numbers of a search and from the list of a title", () => {
    expect(
      mapTitle("tv", { id: 1, name: "x", genre_ids: [18, 80] }, "en"),
    ).toMatchObject({
      genres: ["drama", "crime"],
    });
    expect(
      mapTitle("tv", { id: 1, name: "x", genres: [{ id: 35 }] }, "en").genres,
    ).toEqual(["comedy"]);
  });

  it("does not say the genres when TMDB sent no list, and says none when the list is empty", () => {
    expect(mapTitle("tv", { id: 1, name: "x" }, "en")).not.toHaveProperty(
      "genres",
    );
    expect(
      mapTitle("tv", { id: 1, name: "x", genre_ids: [] }, "en").genres,
    ).toEqual([]);
  });

  it("maps a series and keeps the original title only when it differs", () => {
    const item = mapTitle("tv", breakingBad, "en");

    expect(item.type).toBe("series");
    expect(item.originalTitle).toBeNull();
    expect(item.year).toBe(2008);
    expect(item.synopsis).toEqual({ en: breakingBad.overview });
    expect(item.externalId.id).toBe("tv/1396");
  });

  it("has no image, no synopsis and no year when TMDB has none", () => {
    const item = mapTitle(
      "tv",
      { id: 5, name: "Bare", overview: "  ", poster_path: null },
      "es",
    );

    expect(item).toMatchObject({ imageUrl: null, synopsis: {}, year: null });
  });

  it("falls back to the original title, and ignores a year out of range", () => {
    const item = mapTitle(
      "movie",
      { id: 6, original_title: "Only Original", release_date: "0001-01-01" },
      "en",
    );

    expect(item.title).toBe("Only Original");
    expect(item.year).toBeNull();
  });

  it.each([
    ["Returning Series", "ongoing"],
    ["Ended", "finished"],
    ["Released", "finished"],
    ["Canceled", "cancelled"],
    ["In Production", "upcoming"],
    ["Planned", "upcoming"],
    ["Something new", "unknown"],
  ])("maps the status %s to %s", (status, expected) => {
    expect(mapTitle("tv", { id: 1, name: "x", status }, "en").status).toBe(
      expected,
    );
  });
});

describe("the name in the other language (SAG-49)", () => {
  const entry = (lang: string, region: string, data: unknown) => ({
    iso_639_1: lang,
    iso_3166_1: region,
    data,
  });
  const withTranslations = (translations: unknown) =>
    mapTitle("movie", { ...matrix, translations: { translations } }, "es")
      .titles;

  it("takes the English name of the US for a title asked in Spanish", () => {
    expect(
      withTranslations([
        entry("en", "GB", { title: "The Matrix (UK)" }),
        entry("en", "US", { title: "  The Matrix " }),
      ]),
    ).toEqual({ en: "The Matrix" });
  });

  it("takes the Spanish of Mexico, never the one of Spain, for a title asked in English", () => {
    const translations = [
      entry("es", "ES", { name: "Del revés" }),
      entry("es", "MX", { name: "Intensa-Mente" }),
    ];
    expect(
      mapTitle(
        "tv",
        { id: 1, name: "Inside Out", translations: { translations } },
        "en",
      ).titles,
    ).toEqual({ es: "Intensa-Mente" });
    expect(
      mapTitle(
        "tv",
        {
          id: 1,
          name: "Inside Out",
          translations: { translations: translations.slice(0, 1) },
        },
        "en",
      ),
    ).not.toHaveProperty("titles");
  });

  it("uses the original title where TMDB leaves the name empty, as its own answer does", () => {
    expect(withTranslations([entry("en", "US", { title: "" })])).toEqual({
      en: "The Matrix",
    });
    expect(withTranslations([entry("en", "US", null)])).toEqual({
      en: "The Matrix",
    });
  });

  it("says nothing without translations (a search) or with ones it cannot read", () => {
    expect(mapTitle("movie", matrix, "es")).not.toHaveProperty("titles");
    expect(withTranslations("nonsense")).toBeUndefined();
    expect(
      withTranslations([null, 7, "en", entry("en", "US", { title: 5 })]),
    ).toEqual({ en: "The Matrix" });
    expect(
      mapTitle(
        "movie",
        {
          id: 2,
          title: "Solo",
          translations: { translations: [entry("en", "US", { title: "" })] },
        },
        "es",
      ),
    ).not.toHaveProperty("titles");
  });
});

describe("a name the reader cannot read (SAG-325)", () => {
  const entry = (lang: string, region: string, data: unknown) => ({
    iso_639_1: lang,
    iso_3166_1: region,
    data,
  });
  // TMDB has no Spanish name for Gabbeh (1996): asked in Spanish, it answers the Persian original.
  const gabbeh = (title: string, translations: unknown[]) => ({
    id: 47002,
    title,
    original_title: "گبه",
    translations: { translations },
  });

  it("names a title asked in Spanish by its English name, keeping the original", () => {
    const media = mapTitle(
      "movie",
      gabbeh("گبه", [
        entry("en", "US", { title: "Gabbeh" }),
        entry("es", "MX", { title: "" }),
      ]),
      "es",
    );

    expect(media.title).toBe("Gabbeh");
    expect(media.titles).toEqual({ en: "Gabbeh" });
    expect(media.originalTitle).toBe("گبه");
  });

  it("gives the Spanish name the English one for a title asked in English", () => {
    const media = mapTitle(
      "movie",
      gabbeh("Gabbeh", [entry("es", "MX", { title: "" })]),
      "en",
    );

    expect(media.title).toBe("Gabbeh");
    expect(media.titles).toEqual({ es: "Gabbeh" });
    expect(media.originalTitle).toBe("گبه");
  });

  it("does the same for a series", () => {
    const media = mapTitle(
      "tv",
      {
        id: 1,
        name: "東京ラブストーリー",
        original_name: "東京ラブストーリー",
        translations: {
          translations: [entry("en", "US", { name: "Tokyo Love Story" })],
        },
      },
      "es",
    );

    expect(media.title).toBe("Tokyo Love Story");
    expect(media.originalTitle).toBe("東京ラブストーリー");
  });

  it("keeps the original when no language has a readable name, and a name of digits as it is", () => {
    const unreadable = mapTitle(
      "movie",
      gabbeh("گبه", [entry("en", "US", { title: "" })]),
      "es",
    );
    expect(unreadable.title).toBe("گبه");
    expect(unreadable.titles).toEqual({ en: "گبه" });
    expect(unreadable.originalTitle).toBeNull();

    // An English name in another script is no better: the name of the language asked stays.
    const otherScript = mapTitle(
      "movie",
      gabbeh("گبه", [entry("en", "US", { title: "Габбе" })]),
      "es",
    );
    expect(otherScript.title).toBe("گبه");
    expect(otherScript.titles).toEqual({ en: "Габбе" });

    const digits = mapTitle(
      "movie",
      {
        id: 2,
        title: "1987",
        original_title: "1987",
        translations: {
          translations: [
            entry("en", "US", { title: "1987: When the Day Comes" }),
          ],
        },
      },
      "es",
    );
    expect(digits.title).toBe("1987");

    // Digits of another script are not read as a number by a reader of the site.
    const persianDigits = mapTitle(
      "movie",
      gabbeh("١٩٨٧", [entry("en", "US", { title: "1987" })]),
      "es",
    );
    expect(persianDigits.title).toBe("1987");
  });

  it("keeps the Spanish name TMDB has, whatever the script of the original", () => {
    const media = mapTitle(
      "movie",
      {
        id: 3,
        title: "El viaje de Chihiro",
        original_title: "千と千尋の神隠し",
        translations: {
          translations: [entry("en", "US", { title: "Spirited Away" })],
        },
      },
      "es",
    );

    expect(media.title).toBe("El viaje de Chihiro");
    expect(media.titles).toEqual({ en: "Spirited Away" });
  });
});

describe("the synopsis in both languages (SAG-295)", () => {
  const entry = (lang: string, region: string, data: unknown) => ({
    iso_639_1: lang,
    iso_3166_1: region,
    data,
  });
  const map = (
    locale: "es" | "en",
    translations: unknown,
    overview = "Own text.",
  ) => {
    const item = mapTitle(
      "movie",
      { id: 1, title: "X", overview, translations: { translations } },
      locale,
    );
    return { synopsis: item.synopsis, noSynopsisIn: item.noSynopsisIn };
  };

  it("adds the English of the US to a title asked in Spanish", () => {
    expect(
      map("es", [
        entry("en", "GB", { overview: "British text." }),
        entry("en", "US", { title: "", overview: " US text. " }),
      ]),
    ).toEqual({
      synopsis: { es: "Own text.", en: "US text." },
      noSynopsisIn: undefined,
    });
  });

  it("adds the Spanish of Mexico, then the one of Spain, to a title asked in English", () => {
    const mexico = entry("es", "MX", { overview: "Texto de México." });
    const spain = entry("es", "ES", { overview: "Texto de España." });
    expect(map("en", [spain, mexico]).synopsis).toEqual({
      en: "Own text.",
      es: "Texto de México.",
    });
    expect(
      map("en", [spain, entry("es", "MX", { overview: "" })]).synopsis,
    ).toEqual({ en: "Own text.", es: "Texto de España." });
    expect(map("en", [spain]).synopsis).toEqual({
      en: "Own text.",
      es: "Texto de España.",
    });
  });

  it("keeps TMDB's own answer for the language asked, and fills it from the translations when empty", () => {
    const translations = [
      entry("es", "MX", { overview: "Traducción." }),
      entry("es", "ES", { overview: "De España." }),
    ];
    expect(map("es", translations).synopsis).toEqual({ es: "Own text." });
    expect(map("es", translations, "").synopsis).toEqual({ es: "Traducción." });
    expect(map("es", translations.slice(1), " ").synopsis).toEqual({
      es: "De España.",
    });
    expect(
      map("en", [entry("en", "US", { overview: "From the list." })], "")
        .synopsis,
    ).toEqual({ en: "From the list." });
  });

  it("says the other language has no synopsis when its entry has an empty one", () => {
    for (const data of [
      { title: "Y", overview: "" },
      { overview: "\u{200B}" },
    ]) {
      expect(map("es", [entry("en", "US", data)])).toEqual({
        synopsis: { es: "Own text." },
        noSynopsisIn: ["en"],
      });
    }
    expect(
      map("en", [
        entry("es", "MX", { overview: "" }),
        entry("es", "ES", { overview: "" }),
      ]),
    ).toEqual({ synopsis: { en: "Own text." }, noSynopsisIn: ["es"] });
  });

  it("leaves the other language not asked when its entry sends no synopsis field (SAG-308)", () => {
    // Saying "none there" would empty the text we hold, so only an empty text TMDB sent counts.
    for (const data of [{ overview: 5 }, { title: "Y" }, null]) {
      expect(map("es", [entry("en", "US", data)])).toEqual({
        synopsis: { es: "Own text." },
        noSynopsisIn: undefined,
      });
    }
  });

  it("says the language asked has no synopsis only when TMDB sent an empty one (SAG-308)", () => {
    expect(map("es", [], "")).toEqual({ synopsis: {}, noSynopsisIn: ["es"] });
    const missing = mapTitle("movie", { id: 1, title: "X" }, "es");
    expect(missing.synopsis).toEqual({});
    expect(missing).not.toHaveProperty("noSynopsisIn");
    // A text of the Spanish of Spain fills it, so it is not empty.
    expect(
      map("es", [entry("es", "ES", { overview: "De España." })], ""),
    ).toEqual({ synopsis: { es: "De España." }, noSynopsisIn: undefined });
  });

  it("leaves the other language not asked when TMDB has no entry for it", () => {
    for (const translations of [
      [],
      [entry("en", "GB", { overview: "British text." })],
      "nonsense",
      [null, 7, "en"],
    ]) {
      expect(map("es", translations)).toEqual({
        synopsis: { es: "Own text." },
        noSynopsisIn: undefined,
      });
    }
    // A search brings no translations: the synopsis is the one of the language asked, as before.
    const searched = mapTitle("movie", matrix, "es");
    expect(searched.synopsis).toEqual({ es: matrix.overview });
    expect(searched).not.toHaveProperty("noSynopsisIn");
  });

  it("cleans the synopsis of a translation as one of TMDB's own answer", () => {
    expect(
      map("es", [entry("en", "US", { overview: "One\u{0}\r\nTwo\u{D800}" })])
        .synopsis,
    ).toEqual({ es: "Own text.", en: "One\nTwo" });
  });
});

describe("the texts of a title (SAG-285)", () => {
  it("cleans the title, the original title and the synopsis", () => {
    expect(
      mapTitle(
        "movie",
        {
          id: 1,
          title: "A\u{0}B\u{202E}",
          original_title: "\u{FEFF}Ori\u{D800}ginal",
          overview: "One\u{0}\r\nTwo\u{D800}",
        },
        "es",
      ),
    ).toMatchObject({
      title: "A B",
      originalTitle: "Original",
      synopsis: { es: "One\nTwo" },
    });
  });

  it("cleans the name and the original name of a series", () => {
    expect(
      mapTitle(
        "tv",
        { id: 1, name: "Na\u{2060}me", original_name: "Ot\u{0}ro" },
        "es",
      ),
    ).toMatchObject({ title: "Name", originalTitle: "Ot ro" });
  });

  it("reads a text with nothing to see as none, and takes the original title", () => {
    const item = mapTitle(
      "movie",
      {
        id: 1,
        title: "\u{200B}\u{FEFF}",
        original_title: "Real",
        overview: "\u{200B}",
      },
      "es",
    );

    expect(item).toMatchObject({
      title: "Real",
      originalTitle: null,
      synopsis: {},
    });
    expect(
      mapTitle(
        "movie",
        { id: 1, title: "Real", original_title: "\u{200B}" },
        "es",
      ).originalTitle,
    ).toBeNull();
  });

  it("keeps a name that is not drawn when there is no other", () => {
    // Two films of TMDB are named with this character alone.
    for (const names of [
      { title: "\u{3164}", original_title: "\u{3164}" },
      { title: "", original_title: "\u{3164}" },
      { title: "\u{3164}\u{0}" },
    ]) {
      expect(mapTitle("movie", { id: 1, ...names }, "es")).toMatchObject({
        title: "\u{3164}",
        originalTitle: null,
      });
    }
    expect(
      mapTitle("movie", { id: 1, title: "\u{0}", original_title: " " }, "es")
        .title,
    ).toBe("");
  });

  it("leaves an ordinary title as TMDB spells it", () => {
    const title = "بچه\u{200C}های آسمان";
    const overview = "Línea uno.\n\nLínea dos \u{1F3AC}";

    expect(
      mapTitle("movie", { id: 1, title: ` ${title} `, overview }, "es"),
    ).toMatchObject({ title, synopsis: { es: overview } });
  });
});

describe("genresOf", () => {
  it("turns the numbers of the movies into our genres", () => {
    expect(genresOf([28, 12, 35, 80, 99, 18, 10751, 14, 36, 27])).toEqual([
      "action",
      "adventure",
      "comedy",
      "crime",
      "documentary",
      "drama",
      "family",
      "fantasy",
      "historical",
      "horror",
    ]);
    expect(genresOf([10402, 9648, 10749, 878, 53, 10752, 37])).toEqual([
      "music",
      "mystery",
      "romance",
      "sci_fi",
      "thriller",
      "war",
      "western",
    ]);
  });

  it("splits the joined genres of series in two, once each", () => {
    expect(genresOf([10759, 10765])).toEqual([
      "action",
      "adventure",
      "sci_fi",
      "fantasy",
    ]);
    expect(genresOf([10759, 28])).toEqual(["action", "adventure"]);
  });

  it("maps the genres only series have", () => {
    expect(genresOf([10762, 10763, 10764, 10766, 10767, 10768])).toEqual([
      "family",
      "news",
      "reality",
      "soap_opera",
      "talk_show",
      "war",
    ]);
  });

  it("gives nothing for Animation and TV Movie, which are formats, nor for a number it does not know", () => {
    expect(genresOf([16, 10770, 99999])).toEqual([]);
  });

  it("keeps an anime to the genres it has besides Animation", () => {
    expect(mapTitle("tv", attackOnTitan, "en").genres).toEqual([
      "action",
      "adventure",
    ]);
  });
});

describe("mapParts", () => {
  it("lists each season followed by its episodes", () => {
    expect(
      mapParts([
        {
          season_number: 1,
          name: "Temporada 1",
          air_date: "2013-04-07",
          episodes: [
            { episode_number: 1, name: "Uno", air_date: "2013-04-07" },
          ],
        },
        { season_number: 2, name: "", air_date: null },
      ]),
    ).toEqual([
      {
        kind: "season",
        number: 1,
        title: "Temporada 1",
        airDate: "2013-04-07",
      },
      {
        kind: "episode",
        number: 1,
        title: "Uno",
        airDate: "2013-04-07",
        seasonNumber: 1,
      },
      { kind: "season", number: 2, title: null, airDate: null },
    ]);
  });

  it("reads a date that cannot be stored as no date, and keeps the rest (SAG-282)", () => {
    const bad = ["0000-01-01", "2026-02-30", "soon", "1899-12-31"];
    const parts = mapParts([
      {
        season_number: 1,
        name: "One",
        air_date: "0000-00-00",
        episodes: [
          { episode_number: 1, name: "Old", air_date: "1950-10-15" },
          ...bad.map((air_date, index) => ({
            episode_number: index + 2,
            name: "Bad",
            air_date,
          })),
        ],
      },
    ]);

    expect(parts.map((part) => part.airDate)).toEqual([
      null,
      "1950-10-15",
      null,
      null,
      null,
      null,
    ]);
    expect(parts.map((part) => part.title)).toEqual([
      "One",
      "Old",
      "Bad",
      "Bad",
      "Bad",
      "Bad",
    ]);
  });

  it("cleans a name of what Postgres refuses (SAG-282)", () => {
    const parts = mapParts([
      {
        season_number: 1,
        name: "A\u0000B",
        episodes: [
          { episode_number: 1, name: "Half \ud83d" },
          { episode_number: 2, name: "\u0000" },
          { episode_number: 3, name: "Whole 😀" },
        ],
      },
    ]);

    expect(parts.map((part) => part.title)).toEqual([
      "A B",
      "Half",
      null,
      "Whole 😀",
    ]);
  });

  it("keeps the joiners of a name, which some scripts are written with (SAG-287)", () => {
    const persian = "\u{645}\u{6CC}\u{200C}\u{62E}\u{648}\u{627}\u{647}\u{645}";
    const malayalam = "\u{D15}\u{D4D}\u{200D}";
    const parts = mapParts([
      {
        season_number: 1,
        name: persian,
        episodes: [{ episode_number: 1, name: malayalam }],
      },
    ]);

    expect(parts.map((part) => part.title)).toEqual([persian, malayalam]);
  });
});

describe("the numbers of the parts (SAG-284)", () => {
  /** What is kept, as `S1` for a season and `S1E2` for an episode. */
  const kept = (seasons: unknown[]) =>
    mapParts(seasons as Parameters<typeof mapParts>[0]).map((part) =>
      part.kind === "season"
        ? `S${part.number}`
        : `S${part.seasonNumber}E${part.number}`,
    );
  const episodes = (...numbers: unknown[]) =>
    numbers.map((episode_number) => ({ episode_number }));

  it("keeps ordinary parts as they are, the specials of season 0 and an episode 0 included", () => {
    expect(
      kept([
        { season_number: 0, episodes: episodes(1) },
        { season_number: 1, episodes: episodes(0, 1, 2) },
        { season_number: 2_147_483_647, episodes: episodes(2_147_483_647) },
      ]),
    ).toEqual([
      "S0",
      "S0E1",
      "S1",
      "S1E0",
      "S1E1",
      "S1E2",
      "S2147483647",
      "S2147483647E2147483647",
    ]);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["negative", -1],
    ["decimal", 1.5],
    ["larger than the column takes", 2_147_483_648],
    ["not a number at all", "3"],
    ["not finite", Number.POSITIVE_INFINITY],
  ])("leaves out an episode whose number is %s", (_, bad) => {
    expect(kept([{ season_number: 1, episodes: episodes(1, bad, 2) }])).toEqual(
      ["S1", "S1E1", "S1E2"],
    );
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["negative", -1],
    ["decimal", 2.5],
    ["larger than the column takes", 2_147_483_648],
    ["not a number at all", "2"],
  ])("leaves out a season whose number is %s, with its episodes", (_, bad) => {
    expect(
      kept([
        { season_number: 1, episodes: episodes(1) },
        { season_number: bad, episodes: episodes(1, 2) },
        { season_number: 3, episodes: episodes(1) },
      ]),
    ).toEqual(["S1", "S1E1", "S3", "S3E1"]);
  });

  it("keeps the first episode of a number said twice in a season, and the same number in another season", () => {
    const parts = mapParts([
      {
        season_number: 1,
        episodes: [
          { episode_number: 1, name: "First" },
          { episode_number: 1, name: "Again" },
          { episode_number: 2, name: "Two" },
        ],
      },
      { season_number: 2, episodes: [{ episode_number: 1, name: "Other" }] },
    ]);

    expect(parts.map((part) => part.title)).toEqual([
      null,
      "First",
      "Two",
      null,
      "Other",
    ]);
  });

  it("keeps the first season of a number said twice, and not the episodes of the second", () => {
    const parts = mapParts([
      {
        season_number: 1,
        name: "First",
        episodes: [{ episode_number: 1, name: "Kept" }],
      },
      {
        season_number: 1,
        name: "Again",
        episodes: [
          { episode_number: 1, name: "Dropped" },
          { episode_number: 2, name: "Dropped too" },
        ],
      },
    ]);

    expect(parts.map((part) => part.title)).toEqual(["First", "Kept"]);
  });

  it("reads a list of episodes that is not a list as no episodes", () => {
    expect(kept([{ season_number: 1, episodes: "many" }])).toEqual(["S1"]);
  });

  it("leaves out a season or an episode that is not an object", () => {
    expect(
      kept([
        null,
        "a season",
        { season_number: 1, episodes: [null, ...episodes(1), 7] },
      ]),
    ).toEqual(["S1", "S1E1"]);
  });

  it("has no length for a series whose list of lengths is not a list", () => {
    expect(
      mapTitle(
        "tv",
        { id: 2, name: "B", episode_run_time: 45 as unknown as number[] },
        "es",
      ),
    ).not.toHaveProperty("runtimeMinutes");
  });
});

describe("the poster of a title (SAG-287)", () => {
  const imageOf = (poster_path: unknown) =>
    mapTitle(
      "movie",
      { id: 1, title: "A", poster_path: poster_path as string },
      "es",
    ).imageUrl;

  it.each(["/kqjL17yufvn9OVLyXYpvtyrFfak.jpg", "/a-b_C9.png"])(
    "keeps the address of an ordinary poster: %s",
    (path) => {
      expect(imageOf(path)).toBe(`https://image.tmdb.org/t/p/w500${path}`);
    },
  );

  it.each([
    ["a null character", "/a\u{0}.jpg"],
    ["a null character at the end", "/a.jpg\u{0}"],
    ["half a surrogate pair", "/a\u{D800}.jpg"],
    ["a new line", "/a\n.jpg"],
    ["a path", "/x/../a.jpg"],
    ["a query", "/a.jpg?x=1"],
    ["no slash in front", "a.jpg"],
    ["another kind of file", "/a.svg"],
    ["a number", 7],
  ])("has no picture for a path with %s", (_, path) => {
    expect(imageOf(path)).toBeNull();
  });
});

describe("the length of a title (SAG-61)", () => {
  it("takes the minutes of a movie, and nothing when TMDB sends 0 or none", () => {
    expect(
      mapTitle("movie", { id: 1, title: "A", runtime: 169 }, "es"),
    ).toMatchObject({ runtimeMinutes: 169 });
    for (const runtime of [0, null, undefined, -5, 1.5]) {
      expect(
        mapTitle("movie", { id: 1, title: "A", runtime }, "es"),
      ).not.toHaveProperty("runtimeMinutes");
    }
  });

  it("takes the average of the episode lengths of a series, and ignores the ones that mean nothing", () => {
    expect(
      mapTitle("tv", { id: 2, name: "B", episode_run_time: [45, 50, 0] }, "es"),
    ).toMatchObject({ runtimeMinutes: 48 });
    for (const list of [[], [0], undefined]) {
      expect(
        mapTitle("tv", { id: 2, name: "B", episode_run_time: list }, "es"),
      ).not.toHaveProperty("runtimeMinutes");
    }
  });

  it("keeps the length of each episode that has one", () => {
    const parts = mapParts([
      {
        season_number: 1,
        episodes: [
          { episode_number: 1, runtime: 58 },
          { episode_number: 2, runtime: null },
          { episode_number: 3, runtime: 0 },
        ],
      },
    ]);
    const episodes = parts.filter((part) => part.kind === "episode");

    expect(episodes[0]).toMatchObject({ runtimeMinutes: 58 });
    expect(episodes[1]).not.toHaveProperty("runtimeMinutes");
    expect(episodes[2]).not.toHaveProperty("runtimeMinutes");
  });

  it("reads a length over the limit as not said, and keeps the rest (SAG-284)", () => {
    const [, longest, tooLong, huge] = mapParts([
      {
        season_number: 1,
        episodes: [
          { episode_number: 1, name: "Longest", runtime: 100_000 },
          { episode_number: 2, name: "Too long", runtime: 100_001 },
          { episode_number: 3, name: "Huge", runtime: 10_000_000_000_000 },
        ],
      },
    ]);

    expect(longest).toMatchObject({ runtimeMinutes: 100_000 });
    expect(tooLong).toMatchObject({ number: 2, title: "Too long" });
    expect(tooLong).not.toHaveProperty("runtimeMinutes");
    expect(huge).toMatchObject({ number: 3, title: "Huge" });
    expect(huge).not.toHaveProperty("runtimeMinutes");

    expect(
      mapTitle("movie", { id: 1, title: "A", runtime: 100_000 }, "es"),
    ).toMatchObject({ runtimeMinutes: 100_000 });
    expect(
      mapTitle("movie", { id: 1, title: "A", runtime: 100_001 }, "es"),
    ).not.toHaveProperty("runtimeMinutes");
    // A length over the limit does not count for the average of a series either.
    expect(
      mapTitle(
        "tv",
        { id: 2, name: "B", episode_run_time: [40, 50, 3_000_000_000] },
        "es",
      ),
    ).toMatchObject({ runtimeMinutes: 45 });
  });
});

// A search brings no translations: the name of the other language comes from the same search asked
// in that language (SAG-318).
describe("the name in the other language of a search (SAG-318)", () => {
  const heist = { id: 71446, original_name: "La casa de papel" };

  it("takes it from the answer in the other language", () => {
    const media = mapTitle("tv", { ...heist, name: "La casa de papel" }, "es", {
      ...heist,
      name: "Money Heist",
    });

    expect(media.title).toBe("La casa de papel");
    expect(media.titles).toEqual({ en: "Money Heist" });
  });

  it("names a title the reader cannot read by that name, keeping the original", () => {
    const fortune = { id: 1, original_name: "绝命卦师" };
    const media = mapTitle("tv", { ...fortune, name: "绝命卦师" }, "es", {
      ...fortune,
      name: "Breaking Bad Fortune Teller",
    });

    expect(media.title).toBe("Breaking Bad Fortune Teller");
    expect(media.titles).toEqual({ en: "Breaking Bad Fortune Teller" });
    expect(media.originalTitle).toBe("绝命卦师");
  });

  it("gives the other language the readable name asked when TMDB answered an original nobody reads", () => {
    const fortune = { id: 1, original_name: "绝命卦师" };
    const media = mapTitle(
      "tv",
      { ...fortune, name: "Breaking Bad Fortune Teller" },
      "en",
      { ...fortune, name: "绝命卦师" },
    );

    expect(media.title).toBe("Breaking Bad Fortune Teller");
    expect(media.titles).toEqual({ es: "Breaking Bad Fortune Teller" });
  });

  it("uses the original when the other answer has no name, and prefers translations it holds", () => {
    const noName = mapTitle(
      "movie",
      { id: 2, title: "Matrix", original_title: "The Matrix" },
      "es",
      {
        id: 2,
        original_title: "The Matrix",
      },
    );
    expect(noName.titles).toEqual({ en: "The Matrix" });

    const both = mapTitle(
      "movie",
      {
        id: 2,
        title: "Matrix",
        original_title: "The Matrix",
        translations: {
          translations: [
            {
              iso_639_1: "en",
              iso_3166_1: "US",
              data: { title: "From translations" },
            },
          ],
        },
      },
      "es",
      { id: 2, title: "From the search" },
    );
    expect(both.titles).toEqual({ en: "From translations" });
  });
});
