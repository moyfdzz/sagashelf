import { describe, expect, it } from "vitest";

import type { OpenLibrarySearchDoc } from "./map";
import { pickBook } from "./match";

const doc = (
  id: string,
  title: string,
  author: string,
  year: number,
  editions: number,
  editionTitle?: string,
): OpenLibrarySearchDoc => ({
  key: `/works/${id}`,
  title,
  author_name: [author],
  first_publish_year: year,
  edition_count: editions,
  ...(editionTitle ? { editions: { docs: [{ title: editionTitle }] } } : {}),
});

describe("pickBook (SAG-297)", () => {
  it("takes the one work of that name by the author written, whatever the year", () => {
    const docs = [
      doc("OL1W", "Dune", "Frank Herbert", 1965, 155),
      doc("OL2W", "Dune Messiah", "Frank Herbert", 1969, 101),
      doc("OL3W", "Dune", "Brian Herbert", 2001, 10, "House Harkonnen"),
    ];
    // The year is the one of the edition the person read: it does not count against the author.
    expect(
      pickBook(docs, { title: "dune", author: "F. Herbert", year: 1990 }),
    ).toBe("OL1W");
  });

  it("compares the last word of the author, accents and initials aside", () => {
    const docs = [
      doc("OL1W", "Cien años de soledad", "Gabriel García Márquez", 1967, 209),
    ];
    expect(
      pickBook(docs, {
        title: "Cien anos de soledad",
        author: "Garcia Marquez",
        year: null,
      }),
    ).toBe("OL1W");
    expect(
      pickBook(docs, {
        title: "Cien años de soledad",
        author: "Julio Cortázar",
        year: null,
      }),
    ).toBeNull();
  });

  it("finds a work by the title of the edition that matched, so a Spanish name finds its book", () => {
    const docs = [
      doc(
        "OL1W",
        "The Hunger Games",
        "Suzanne Collins",
        2008,
        143,
        "Los juegos del hambre",
      ),
    ];
    expect(
      pickBook(docs, {
        title: "Los juegos del hambre",
        author: "Suzanne Collins",
        year: null,
      }),
    ).toBe("OL1W");
  });

  it("never takes a work whose name is only close to the one written", () => {
    const docs = [doc("OL1W", "Dune Messiah", "Frank Herbert", 1969, 101)];
    expect(
      pickBook(docs, { title: "Dune", author: "Frank Herbert", year: null }),
    ).toBeNull();
  });

  it("without an author, needs the first year of the work", () => {
    const docs = [
      doc("OL1W", "It", "Stephen King", 1986, 96),
      doc("OL2W", "It", "Someone Else", 2015, 3),
    ];
    expect(pickBook(docs, { title: "It", author: null, year: 1986 })).toBe(
      "OL1W",
    );
    expect(
      pickBook(docs, { title: "It", author: null, year: 1990 }),
    ).toBeNull();
  });

  it("needs an author or a year, and an author with a word in it", () => {
    const docs = [doc("OL1W", "Dune", "Frank Herbert", 1965, 155)];
    expect(
      pickBook(docs, { title: "Dune", author: null, year: null }),
    ).toBeNull();
    expect(
      pickBook(docs, { title: "Dune", author: " .", year: 1965 }),
    ).toBeNull();
  });

  it("counts the works of one title and first author as one book, the one with the most editions", () => {
    const docs = [
      // 135 is not 5 times 40: only counting them as one book leaves a single work.
      doc("OL2W", "Pedro Páramo", "Juan Rulfo", 1955, 40),
      doc("OL1W", "Pedro Páramo", "Juan Rulfo", 1955, 135),
      doc("OL3W", "pedro páramo", "Juan Rulfo", 1981, 3),
    ];
    expect(
      pickBook(docs, { title: "Pedro Páramo", author: "Rulfo", year: null }),
    ).toBe("OL1W");
  });

  it("with an author and a year, breaks a tie by the year", () => {
    const docs = [
      doc("OL1W", "Rayuela", "Julio Cortázar", 1963, 20),
      doc("OL2W", "Rayuela", "Otro Cortázar", 1990, 20),
    ];
    expect(
      pickBook(docs, { title: "Rayuela", author: "Cortázar", year: 1963 }),
    ).toBe("OL1W");
    // A year that fits neither leaves the tie as it was.
    expect(
      pickBook(docs, { title: "Rayuela", author: "Cortázar", year: 2000 }),
    ).toBeNull();
  });

  it("takes the work that has five times the editions of the next, and lists a closer tie", () => {
    const lead = [
      doc("OL1W", "Pride and Prejudice", "Jane Austen", 1813, 50),
      doc(
        "OL2W",
        "Pride and Prejudice [adaptation]",
        "Jane Austen",
        1984,
        1,
        "Pride and Prejudice",
      ),
      doc(
        "OL3W",
        "Pride and Prejudice (study guide)",
        "Jane Austen",
        2001,
        10,
        "Pride and Prejudice",
      ),
    ];
    expect(
      pickBook(lead, {
        title: "Pride and Prejudice",
        author: "Austen",
        year: null,
      }),
    ).toBe("OL1W");
    const close = [
      doc(
        "OL1W",
        "The Lord of the Rings",
        "J.R.R. Tolkien",
        1954,
        253,
        "El señor de los anillos",
      ),
      doc(
        "OL2W",
        "The Fellowship of the Ring",
        "J.R.R. Tolkien",
        1954,
        319,
        "El señor de los anillos",
      ),
    ];
    expect(
      pickBook(close, {
        title: "El señor de los anillos",
        author: "Tolkien",
        year: null,
      }),
    ).toBeNull();
  });

  it("reads two works with no editions said as a tie", () => {
    const docs = [
      { key: "/works/OL1W", title: "Dune", author_name: ["Frank Herbert"] },
      { key: "/works/OL2W", title: "Dune", author_name: ["Brian Herbert"] },
    ];
    expect(
      pickBook(docs, { title: "Dune", author: "Herbert", year: null }),
    ).toBeNull();
  });

  it("never answers a key that is not a work, nor lets it stand against one", () => {
    const edition = {
      ...doc("OL9W", "Dune", "Frank Herbert", 1965, 900),
      key: "/books/OL1M",
    };
    expect(
      pickBook([edition], { title: "Dune", author: "Herbert", year: null }),
    ).toBeNull();
    expect(
      pickBook([edition, doc("OL1W", "Dune", "F. Herbert", 1965, 155)], {
        title: "Dune",
        author: "Herbert",
        year: null,
      }),
    ).toBe("OL1W");
  });
});
