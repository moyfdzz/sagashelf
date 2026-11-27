import { describe, expect, it } from "vitest";

import { dune, duneDuplicate, duneMessiah } from "../../testing/open-library";
import {
  descriptionOf,
  genresOfSubjects,
  groupWorks,
  hasSpanishEdition,
  mapWork,
  parseExternalId,
  pickSpanishTitle,
  spanishEditionTitles,
  withSpanishTitle,
} from "./map";

describe("genresOfSubjects", () => {
  it("reads the subjects that clearly name a genre, whatever their case", () => {
    expect(
      genresOfSubjects([
        "Fiction",
        "Science fiction",
        "FANTASY fiction",
        "Detective and mystery stories",
        "Horror tales",
        "Love stories",
        "Suspense fiction",
        "Humorous stories",
        "Historical fiction",
        "Vampires -- Fiction",
      ]),
    ).toEqual([
      "sci_fi",
      "fantasy",
      "mystery",
      "horror",
      "romance",
      "thriller",
      "comedy",
      "historical",
      "vampire",
    ]);
  });

  it("gives each genre once and drops the noise of the subjects", () => {
    expect(
      genresOfSubjects([
        "Science fiction",
        "Science fiction, American",
        "Juvenile literature",
        "Accessible book",
        "In library",
        "Ecology",
      ]),
    ).toEqual(["sci_fi"]);
  });

  it("does not take a word that only looks like a genre", () => {
    // A history book is not historical fiction, and "war" alone is not a war story.
    expect(
      genresOfSubjects([
        "History",
        "World War, 1939-1945",
        "Warfare",
        "Fantastic",
      ]),
    ).toEqual([]);
  });
});

describe("the texts of a book (SAG-285)", () => {
  const key = "/works/OL893414W";

  it("cleans the title and the authors, and leaves out an author with nothing to see", () => {
    expect(
      mapWork({
        key,
        title: "Du\u{FEFF}ne\u{0}Two\u{D800}",
        author_name: ["Frank\u{0}Herbert\u{202E}", "\u{200B}"],
      }),
    ).toMatchObject({ title: "Dune Two", creators: ["Frank Herbert"] });
    expect(
      mapWork({ key, title: "x", author_name: ["\u{200B}"] }),
    ).not.toHaveProperty("creators");
  });

  it("is no book when its title has nothing to see", () => {
    expect(mapWork({ key, title: "\u{200B}\u{0}" })).toBeNull();
  });

  it("cleans the description and keeps its lines", () => {
    expect(descriptionOf({ description: "One\u{0}\r\nTwo\u{D800}" })).toBe(
      "One\nTwo",
    );
    expect(descriptionOf({ description: { value: "\u{200B}" } })).toBeNull();
  });

  it("cleans the title of an edition, and compares it with the cleaned original", () => {
    expect(pickSpanishTitle(["El ja\u{FEFF}rdín\u{0}azul"], "Other")).toBe(
      "El jardín azul",
    );
    // A search hands the original title on as it came: the same title is not a Spanish one.
    expect(
      pickSpanishTitle(["Dune Messiah"], "Dune\u{0}Mess\u{FEFF}iah"),
    ).toBeNull();
  });
});

describe("the cover of a book (SAG-287)", () => {
  const imageOf = (cover_i: unknown) =>
    mapWork({
      key: "/works/OL5W",
      title: "A",
      cover_i: cover_i as number,
    })?.imageUrl;

  it("keeps the address of an ordinary cover", () => {
    expect(imageOf(11481354)).toBe(
      "https://covers.openlibrary.org/b/id/11481354-L.jpg",
    );
  });

  it.each([
    ["the -1 of a removed cover", -1],
    ["a decimal", 1.5],
    ["a number too long", 1e13],
    ["a null character", "1\u{0}"],
    ["half a surrogate pair", "1\u{D800}"],
    ["a path", "1/../2"],
    ["a query", "1?x=1"],
  ])("has no picture for %s", (_, id) => {
    expect(imageOf(id)).toBeNull();
  });
});

describe("mapWork genres", () => {
  const doc = { key: "/works/OL893414W", title: "Dune" };

  it("does not say the genres when the subjects were not given, as in a search", () => {
    expect(mapWork(doc)).not.toHaveProperty("genres");
  });

  it("says the genres of the subjects, and none for a work with no subject of ours", () => {
    expect(mapWork(doc, null, ["Science fiction"])?.genres).toEqual(["sci_fi"]);
    expect(mapWork(doc, null, ["Fiction"])?.genres).toEqual([]);
    expect(mapWork(doc, null, [])?.genres).toEqual([]);
  });
});

describe("pickSpanishTitle", () => {
  const pick = (
    titles: (string | null | undefined)[],
    original = "The Butterfly Garden",
  ) => pickSpanishTitle(titles, original);

  it("takes the title most editions share, whatever the capitals", () => {
    expect(
      pick([
        "El Jardín de Las Mariposas",
        "El jardín de las mariposas",
        "El jardín de las mariposas",
      ]),
    ).toBe("El jardín de las mariposas");
  });

  it("takes the only title when there is one", () => {
    expect(pick(["El jardín de las mariposas"])).toBe(
      "El jardín de las mariposas",
    );
  });

  it("is no answer when two titles tie", () => {
    expect(
      pick(["El jardín de las mariposas", "Jardín de mariposas"]),
    ).toBeNull();
  });

  it("ignores empty titles, and the original title itself with other capitals or accents", () => {
    expect(pick(["", "   ", null, undefined])).toBeNull();
    expect(pick(["the butterfly garden"])).toBeNull();
    expect(pick(["Dune"], "Dune")).toBeNull();
    expect(pick(["Jardín"], "Jardin")).toBeNull();
  });

  it("ignores a title with two languages, a note or a collection", () => {
    expect(
      pick([
        "Dune / Duna",
        "El Mesias De Dune/Dune Messiah",
        "Hijos De Dune (Dune Chronicles, Book 3)",
        "Dios Emperador [edición]",
      ]),
    ).toBeNull();
  });

  it("joins repeated spaces, and a clean title wins over the noisy ones", () => {
    expect(pick(["Dune  /  Duna", "El   mesías  de Dune"])).toBe(
      "El mesías de Dune",
    );
  });

  it("takes the first spelling when the spellings tie", () => {
    expect(pick(["El Jardín", "El jardín"])).toBe("El Jardín");
  });
});

describe("spanishEditionTitles", () => {
  it("keeps the titles of the editions in Spanish only", () => {
    expect(
      spanishEditionTitles([
        { title: "A", languages: [{ key: "/languages/spa" }] },
        { title: "B", languages: [{ key: "/languages/eng" }] },
        { title: "C", languages: [] },
        { title: "D" },
      ]),
    ).toEqual(["A"]);
  });
});

describe("hasSpanishEdition and withSpanishTitle", () => {
  it("reads the languages of the editions", () => {
    expect(hasSpanishEdition({ language: ["eng", "spa"] })).toBe(true);
    expect(hasSpanishEdition({ language: ["eng"] })).toBe(false);
    expect(hasSpanishEdition({})).toBe(false);
  });

  it("moves the given title to the original title, or changes nothing", () => {
    const book = mapWork(dune);
    if (!book) throw new Error("Expected a book");

    expect(withSpanishTitle(book, "Duna")).toMatchObject({
      title: "Duna",
      originalTitle: "Dune",
      titles: { en: "Dune" },
    });
    expect(withSpanishTitle(book, null)).toBe(book);
  });
});

describe("parseExternalId", () => {
  it("takes the key with or without the path", () => {
    expect(parseExternalId("/works/OL893414W")).toBe("OL893414W");
    expect(parseExternalId("OL893414W")).toBe("OL893414W");
  });

  it("refuses what is not a work key, so nothing odd reaches a URL", () => {
    for (const value of [
      "",
      "OL893414M",
      "ol893414w",
      "OL1W/../x",
      "tv/1429",
      "/authors/OL1A",
    ]) {
      expect(parseExternalId(value), value).toBeNull();
    }
  });
});

describe("descriptionOf", () => {
  it("reads a plain text and an object with a value, and turns CRLF into line breaks", () => {
    expect(descriptionOf({ description: "A\r\nB" })).toBe("A\nB");
    expect(descriptionOf({ description: { value: " Text " } })).toBe("Text");
  });

  it("is null when there is none", () => {
    expect(descriptionOf({})).toBeNull();
    expect(descriptionOf({ description: "  " })).toBeNull();
    expect(descriptionOf({ description: {} })).toBeNull();
  });
});

describe("mapWork", () => {
  it("maps a work to a book", () => {
    expect(mapWork(dune)).toEqual({
      type: "book",
      title: "Dune",
      originalTitle: null,
      year: 1965,
      synopsis: {},
      creators: ["Frank Herbert"],
      imageUrl: "https://covers.openlibrary.org/b/id/11481354-L.jpg",
      status: "unknown",
      popularity: 100,
      externalId: { provider: "open_library", id: "OL893414W" },
    });
  });

  it("leaves out what the work does not have", () => {
    const book = mapWork({ key: "/works/OL5W", title: "Anonymous" });

    expect(book).toMatchObject({ year: null, imageUrl: null, popularity: 0 });
    expect(book).not.toHaveProperty("creators");
  });

  it("keeps the year of an old book, and reads one the table refuses as none (SAG-282)", () => {
    const yearOf = (first_publish_year: number) =>
      mapWork({ key: "/works/OL5W", title: "Old", first_publish_year })?.year;

    expect(yearOf(1488)).toBe(1488);
    for (const year of [1, 960, 2201]) {
      expect(yearOf(year), String(year)).toBeNull();
    }
  });

  it("is null for a record without a usable key or title", () => {
    expect(mapWork({ title: "No key" })).toBeNull();
    expect(mapWork({ key: "/works/OL5W", title: "  " })).toBeNull();
    expect(mapWork({ key: "/books/OL5M", title: "An edition" })).toBeNull();
  });
});

describe("groupWorks", () => {
  it("keeps one work for a title and author, the one with more editions, in the first place", () => {
    const works = [duneDuplicate, duneMessiah, dune].map((doc) => mapWork(doc));
    const grouped = groupWorks(works.filter((item) => item !== null));

    expect(grouped.map((item) => item.externalId.id)).toEqual([
      "OL893414W",
      "OL893461W",
    ]);
  });

  it("keeps two books with the same title and different authors", () => {
    const a = mapWork({
      key: "/works/OL1W",
      title: "Home",
      author_name: ["A"],
    });
    const b = mapWork({
      key: "/works/OL2W",
      title: "Home",
      author_name: ["B"],
    });

    expect(groupWorks([a, b].filter((item) => item !== null))).toHaveLength(2);
  });
});
