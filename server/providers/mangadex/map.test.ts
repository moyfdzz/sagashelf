import { describe, expect, it } from "vitest";

import {
  adult,
  berserk,
  berserkId,
  vrmmo,
  vrmmoId,
} from "../../testing/mangadex";
import {
  crossIdsOfLinks,
  genresOfTags,
  mapManga,
  parseExternalId,
  plainDescription,
} from "./map";

describe("parseExternalId", () => {
  it("takes a uuid in any case and gives it in lowercase", () => {
    expect(parseExternalId(vrmmoId.toUpperCase())).toBe(vrmmoId);
  });

  it("refuses what is not a uuid, so nothing odd reaches a URL", () => {
    for (const value of ["", "123", `${vrmmoId}/../x`, "movie/603", "OL1W"]) {
      expect(parseExternalId(value), value).toBeNull();
    }
  });
});

describe("plainDescription", () => {
  it("cuts at the rule that starts the credits and links", () => {
    expect(plainDescription("Story.\n\n___\n**Designer:** x")).toBe("Story.");
    expect(plainDescription("Story.\n\n---\n\nNote")).toBe("Story.");
  });

  it("turns Markdown links into their text and drops the bold marks", () => {
    expect(
      plainDescription("A **bold** tale from [Someone](https://x.test)."),
    ).toBe("A bold tale from Someone.");
  });

  it("is null for nothing", () => {
    expect(plainDescription(undefined)).toBeNull();
    expect(plainDescription("  ")).toBeNull();
    expect(plainDescription("---\nonly credits")).toBeNull();
  });
});

describe("the texts of a manga (SAG-285)", () => {
  const manga = (
    attributes: Record<string, unknown>,
    relationships: { type: string; name?: string; fileName?: string }[] = [],
  ) =>
    mapManga(
      {
        id: vrmmoId,
        attributes,
        relationships: relationships.map(({ type, ...rest }, index) => ({
          id: String(index),
          type,
          attributes: rest,
        })),
      },
      "en",
    );

  it("cleans the title, the original title, the descriptions and the creators", () => {
    expect(
      manga(
        {
          title: { "ja-ro": "Ro\u{0}maji\u{202E}" },
          altTitles: [{ en: "Eng\u{FEFF}lish\u{D800}" }],
          description: {
            en: "A [li\u{0}nk](https://x.test)\u{D800}.",
            es: "Una\u{2060} historia.",
          },
        },
        [{ type: "author", name: "Au\u{0}thor\u{D800}" }],
      ),
    ).toMatchObject({
      title: "English",
      originalTitle: "Ro maji",
      synopsis: { en: "A link.", es: "Una historia." },
      creators: ["Au thor"],
    });
  });

  it("passes over a title with nothing to see, in every place it is looked for", () => {
    const hidden = "\u{200B}\u{FEFF}";
    expect(
      manga({
        title: { ja: hidden },
        altTitles: [{ en: hidden }, { en: "Seen" }],
      })?.title,
    ).toBe("Seen");
    expect(
      manga({ title: { ja: hidden }, altTitles: [{ ko: "Other" }] })?.title,
    ).toBe("Other");
    expect(manga({ title: { ja: hidden } })).toBeNull();
  });

  it("looks past a hidden title at every one after it", () => {
    expect(
      manga({
        title: { ja: "\u{200B}" },
        altTitles: [{ ja: "\u{200B}" }, { ko: "Other" }],
      })?.title,
    ).toBe("Other");
    expect(
      manga({
        originalLanguage: "ko",
        title: { en: "\u{200B}" },
        altTitles: [{ ko: "\u{200B}" }, { en: "Seen" }, { ko: "Own" }],
      }),
    ).toMatchObject({ title: "Seen", originalTitle: "Own" });
  });

  it("leaves out an empty creator and counts one that cleans to the same name once", () => {
    expect(
      manga({ title: { en: "x" } }, [
        { type: "author", name: "Name" },
        { type: "artist", name: "Na\u{FEFF}me" },
        { type: "artist", name: "\u{200B}" },
      ])?.creators,
    ).toEqual(["Name"]);
  });

  it("has no description that shows nothing", () => {
    expect(plainDescription("\u{200B}\u{0}")).toBeNull();
    expect(
      manga({ title: { en: "x" }, description: { en: "\u{200B}" } })?.synopsis,
    ).toEqual({});
  });
});

describe("the cover of a manga (SAG-287)", () => {
  const file = "fac369b9-c8f3-4fa2-b9da-f2fab0a9ca35";
  const imageOf = (fileName: string) =>
    mapManga(
      {
        id: vrmmoId,
        attributes: { title: { en: "x" } },
        relationships: [
          { id: "1", type: "cover_art", attributes: { fileName } },
        ],
      },
      "en",
    )?.imageUrl;

  it.each(["jpg", "jpeg", "png", "webp", "gif"])(
    "keeps the address of an ordinary cover: %s",
    (ending) => {
      expect(imageOf(` ${file}.${ending} `)).toBe(
        `https://uploads.mangadex.org/covers/${vrmmoId}/${file}.${ending}`,
      );
    },
  );

  it.each([
    ["a null character", `${file}\u{0}.jpg`],
    ["a null character at the end", `${file}.jpg\u{0}`],
    ["half a surrogate pair", `${file}\u{D800}.jpg`],
    ["a character nobody sees", `${file}\u{200B}.jpg`],
    ["a path", `../${file}.jpg`],
    ["a query", `${file}.jpg?x=1`],
    ["another name", "cover.jpg"],
  ])("has no picture for a file name with %s", (_, fileName) => {
    expect(imageOf(fileName)).toBeNull();
  });
});

describe("the ids in other catalogs (SAG-16)", () => {
  it("keeps the AniList and MyAnimeList ids, the bridge to Wikidata", () => {
    expect(mapManga(berserk, "en")?.crossIds).toEqual({
      mal: "2",
      anilist: "30002",
      mangaupdates: "51239621230",
    });
  });

  it("reads the MangaUpdates id from base 36 (SAG-327)", () => {
    expect(crossIdsOfLinks({ mu: "ylx5wzn" })).toEqual({
      mangaupdates: "75336092483",
    });
    expect(crossIdsOfLinks({ mu: " PB8UWDS " })).toEqual({
      mangaupdates: "55099564912",
    });
  });

  it("leaves out an old MangaUpdates id and anything that is not one", () => {
    for (const mu of ["153285", "abc", "ylx5wzn1", "ylx-5wz", "../../x", ""]) {
      expect(crossIdsOfLinks({ mu }), mu).toEqual({});
    }
  });

  it("says 'asked, none given' for a manga with no links", () => {
    expect(mapManga(vrmmo, "en")?.crossIds).toEqual({});
  });

  it("drops what is not a plain number", () => {
    expect(crossIdsOfLinks({ al: "30002", mal: "x/../1" })).toEqual({
      anilist: "30002",
    });
    expect(crossIdsOfLinks(null)).toEqual({});
    expect(crossIdsOfLinks(undefined)).toEqual({});
  });
});

describe("genresOfTags", () => {
  const tag = (name: string, group: string) => ({
    attributes: { name: { en: name }, group },
  });

  it("reads the genres and the themes that match one of ours, once each", () => {
    expect(
      genresOfTags([
        tag("Isekai", "genre"),
        tag("Mecha", "genre"),
        tag("Superhero", "genre"),
        tag("Magical Girls", "genre"),
        tag("Reverse Harem", "theme"),
        tag("Harem", "theme"),
        tag("Ghosts", "theme"),
        tag("Demons", "theme"),
        tag("Police", "theme"),
        tag("Mafia", "theme"),
      ]),
    ).toEqual([
      "isekai",
      "mecha",
      "superhero",
      "magical_girl",
      "harem",
      "supernatural",
      "crime",
    ]);
  });

  it("matches the English name whatever its case, with the quotes of Boys' Love", () => {
    expect(
      genresOfTags([
        tag("SCI-FI", "genre"),
        tag("slice of life", "genre"),
        tag("Boys' Love", "genre"),
        tag("Girls' Love", "genre"),
      ]),
    ).toEqual(["sci_fi", "slice_of_life", "boys_love", "girls_love"]);
  });

  it("never reads the groups format and content, even when the name matches", () => {
    expect(
      genresOfTags([tag("Action", "format"), tag("Horror", "content")]),
    ).toEqual([]);
  });

  it("drops the tags that have no genre of ours, and the ones with no name or group", () => {
    expect(
      genresOfTags([
        tag("Aliens", "theme"),
        tag("Loli", "theme"),
        { attributes: { group: "genre" } },
        { attributes: { name: { en: "Action" } } },
        {},
      ]),
    ).toEqual([]);
  });
});

describe("mapManga", () => {
  it("chooses the title in the language of the visitor from the alternative titles", () => {
    expect(mapManga(berserk, "es")?.title).toBe("Berserk (edición en español)");
    expect(mapManga(berserk, "en")?.title).toBe("Berserk");
  });

  it("keeps the title of the other language, as a visitor in it would get it (SAG-49)", () => {
    expect(mapManga(berserk, "es")?.titles).toEqual({ en: "Berserk" });
    expect(mapManga(berserk, "en")?.titles).toEqual({
      es: "Berserk (edición en español)",
    });
  });

  it("maps a manga: authors once, the cover, the status and both descriptions", () => {
    expect(mapManga(berserk, "en")).toEqual({
      type: "manga",
      title: "Berserk",
      titles: { es: "Berserk (edición en español)" },
      originalTitle: null,
      year: 1989,
      synopsis: {
        es: "Guts, un ex mercenario, caza demonios.",
        en: "Guts, a former mercenary, hunts demons.",
      },
      creators: ["Miura Kentarou"],
      crossIds: { mal: "2", anilist: "30002", mangaupdates: "51239621230" },
      genres: [
        "action",
        "adventure",
        "supernatural",
        "drama",
        "fantasy",
        "horror",
        "psychological",
        "tragedy",
      ],
      imageUrl: `https://uploads.mangadex.org/covers/${berserkId}/11111111-2222-4333-8444-555555555555.jpg`,
      status: "ongoing",
      popularity: 0,
      adult: false,
      externalId: { provider: "mangadex", id: berserkId },
    });
  });

  it("reads a year the table refuses as none (SAG-282)", () => {
    const yearOf = (year: number) =>
      mapManga(
        { ...berserk, attributes: { ...berserk.attributes, year } },
        "en",
      )?.year;

    expect(yearOf(1812)).toBe(1812);
    for (const year of [0, 999, 2201, 1999.5]) {
      expect(yearOf(year), String(year)).toBeNull();
    }
  });

  it("keeps the title MangaDex lists as the original when it differs from the one shown", () => {
    expect(mapManga(berserk, "es")?.originalTitle).toBe("Berserk");
  });

  it("falls back to English and then to what is listed", () => {
    expect(mapManga(vrmmo, "es")?.title).toContain("VRMMO Chronicles");
    const onlyRomaji = {
      ...berserk,
      attributes: { ...berserk.attributes, altTitles: [] },
    };
    expect(mapManga(onlyRomaji, "es")?.title).toBe("Berserk");
  });

  it("maps the statuses it knows and calls the rest unknown", () => {
    const withStatus = (status: string) =>
      mapManga({ ...vrmmo, attributes: { ...vrmmo.attributes, status } }, "en")
        ?.status;

    expect(withStatus("completed")).toBe("finished");
    expect(withStatus("ongoing")).toBe("ongoing");
    expect(withStatus("cancelled")).toBe("cancelled");
    expect(withStatus("hiatus")).toBe("unknown");
  });

  it("leaves out what the manga does not have", () => {
    const bare = mapManga(
      {
        id: vrmmoId,
        attributes: { title: { en: "Bare" }, contentRating: "safe" },
      },
      "en",
    );

    expect(bare).toMatchObject({ year: null, imageUrl: null, synopsis: {} });
    expect(bare).not.toHaveProperty("creators");
    // MangaDex always sends tags, so a manga without any is "asked, none of ours fits".
    expect(bare?.genres).toEqual([]);
  });

  it("maps erotica as adult and the ratings for everybody as not adult (SAG-70)", () => {
    const rated = (contentRating: string) =>
      mapManga(
        { id: vrmmoId, attributes: { title: { en: "Rated" }, contentRating } },
        "en",
      )?.adult;

    expect(rated("erotica")).toBe(true);
    expect(rated("suggestive")).toBe(false);
    expect(rated("safe")).toBe(false);
  });

  it("is null for pornography, a rating it does not know, a record with no title and a bad id", () => {
    expect(mapManga(adult, "en")).toBeNull();
    expect(
      mapManga(
        {
          id: vrmmoId,
          attributes: { title: { en: "X" }, contentRating: "new" },
        },
        "en",
      ),
    ).toBeNull();
    expect(
      mapManga({ id: vrmmoId, attributes: { title: {} } }, "en"),
    ).toBeNull();
    expect(mapManga({ id: "nope", attributes: {} }, "en")).toBeNull();
  });
});
