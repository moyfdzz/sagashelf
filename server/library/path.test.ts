import { describe, expect, it } from "vitest";

import { libraryPath } from "./path";
import { libraryQuerySchema } from "./schema";
import { librarySections, type LibrarySectionKey } from "./values";

const queryOf = (search: string) =>
  libraryQuerySchema.parse(Object.fromEntries(new URLSearchParams(search)));
const firstPages = Object.fromEntries(
  librarySections.map((section) => [section, 1]),
) as Record<LibrarySectionKey, number>;

describe("libraryPath", () => {
  it("is the plain library when nothing is set", () => {
    const query = queryOf("");

    expect(libraryPath(query, query.pages)).toBe("/library");
  });

  it("keeps the tab, the search, the filters, the sort and the view", () => {
    const query = queryOf(
      "type=book&q=dune&year=1965&score=8&visibility=public&sort=title&view=grid",
    );

    expect(libraryPath(query, query.pages)).toBe(
      "/library?type=book&q=dune&year=1965&score=8&visibility=public&sort=title&view=grid",
    );
  });

  it("keeps an exact score through tabs and pages, and drops it alone or with the other filters (SAG-61)", () => {
    const rated = queryOf("rated=6&year=2014&type=movie");

    expect(libraryPath(rated, rated.pages)).toBe(
      "/library?type=movie&year=2014&rated=6",
    );
    expect(libraryPath(rated, rated.pages, { type: "manga" })).toBe(
      "/library?type=manga&year=2014&rated=6",
    );
    expect(libraryPath(rated, rated.pages, { unrate: true })).toBe(
      "/library?type=movie&year=2014",
    );
    expect(libraryPath(rated, rated.pages, { clear: true })).toBe(
      "/library?type=movie",
    );
  });

  it("keeps a genre through tabs and pages, and drops it alone or with the other filters (SAG-86)", () => {
    const genre = queryOf("genre=isekai&year=2020&type=manga");

    expect(libraryPath(genre, genre.pages)).toBe(
      "/library?type=manga&year=2020&genre=isekai",
    );
    expect(libraryPath(genre, genre.pages, { type: "anime" })).toBe(
      "/library?type=anime&year=2020&genre=isekai",
    );
    expect(libraryPath(genre, genre.pages, { ungenre: true })).toBe(
      "/library?type=manga&year=2020",
    );
    expect(libraryPath(genre, genre.pages, { clear: true })).toBe(
      "/library?type=manga",
    );
  });

  it("keeps the genre and the exact score apart, so each one can be removed alone (SAG-86)", () => {
    const both = queryOf("rated=8&genre=drama");

    expect(libraryPath(both, both.pages)).toBe("/library?rated=8&genre=drama");
    expect(libraryPath(both, both.pages, { unrate: true })).toBe(
      "/library?genre=drama",
    );
    expect(libraryPath(both, both.pages, { ungenre: true })).toBe(
      "/library?rated=8",
    );
  });

  it("keeps a score of none, as the minimum scores are kept", () => {
    const none = queryOf("score=none&type=book");
    const minimum = queryOf("score=8");

    expect(libraryPath(none, none.pages)).toBe("/library?type=book&score=none");
    expect(libraryPath(minimum, minimum.pages)).toBe("/library?score=8");
    // Changing the tab keeps the filter; clearing the filters drops it.
    expect(libraryPath(none, none.pages, { type: "manga" })).toBe(
      "/library?type=manga&score=none",
    );
    expect(libraryPath(none, none.pages, { clear: true })).toBe(
      "/library?type=book",
    );
  });

  it("drops the default sort, and the pages unless it is told to keep them", () => {
    const query = queryOf("sort=recent&completed_page=3");

    expect(libraryPath(query, query.pages)).toBe("/library");
    expect(libraryPath(query, query.pages, { keepPages: true })).toBe(
      "/library?completed_page=3",
    );
  });

  it("changes the tab or the view and sends every section to its first page", () => {
    const query = queryOf("type=book&q=dune&completed_page=3");

    expect(libraryPath(query, query.pages, { type: "manga" })).toBe(
      "/library?type=manga&q=dune",
    );
    expect(libraryPath(query, query.pages, { type: null })).toBe(
      "/library?q=dune",
    );
    expect(libraryPath(query, query.pages, { view: "titles" })).toBe(
      "/library?type=book&q=dune&view=titles",
    );
  });

  it("clears the search and the filters but not the tab", () => {
    const query = queryOf("type=book&q=dune&year=1965&sort=title");

    expect(libraryPath(query, query.pages, { clear: true })).toBe(
      "/library?type=book",
    );
  });

  it("moves one section to another page and keeps the others where they are", () => {
    const query = queryOf("in_progress_page=2&completed_page=4");

    expect(
      libraryPath(query, query.pages, {
        section: { status: "completed", page: 5 },
      }),
    ).toBe("/library?in_progress_page=2&completed_page=5");
    expect(
      libraryPath(query, firstPages, {
        section: { status: "planned", page: 2 },
      }),
    ).toBe("/library?planned_page=2");
  });

  it("keeps the page of the favorites like the page of a status (SAG-112)", () => {
    const query = queryOf("favorites_page=3&planned_page=2");

    expect(query.pages.favorites).toBe(3);
    expect(
      libraryPath(query, query.pages, {
        section: { status: "planned", page: 1 },
      }),
    ).toBe("/library?favorites_page=3");
    expect(
      libraryPath(query, firstPages, {
        section: { status: "favorites", page: 2 },
      }),
    ).toBe("/library?favorites_page=2");
  });
});
