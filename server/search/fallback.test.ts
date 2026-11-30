import { describe, expect, it, vi } from "vitest";

import type { GoogleBook, GoogleBooksClient } from "../providers/google-books";
import { ProviderError } from "../providers/http";
import type { MediaProvider } from "../providers/types";
import { askBookFallback } from "./fallback";

function book(volumeId: string, isbns: string[]): GoogleBook {
  return {
    volumeId,
    title: `Book ${volumeId}`,
    authors: [],
    year: null,
    isbns,
    coverFile: null,
  };
}

const found = [
  book("withWork0001", ["9780441172719"]),
  book("noWork000001", ["9786071234568"]),
  book("noIsbn000001", []),
  // Two ISBNs of one volume that Open Library files under two works.
  book("twoWorks0001", ["9780593099322", "9780000000002"]),
];

function google(
  search: GoogleBooksClient["search"] = async () => found,
): GoogleBooksClient {
  return { search: vi.fn(search) };
}

function openLibrary(
  worksByIsbn: NonNullable<MediaProvider["worksByIsbn"]> = async () =>
    new Map([
      ["9780441172719", "OL893414W"],
      ["9780593099322", "OL893414W"],
      ["9780000000002", "OL1234567W"],
    ]),
) {
  return {
    id: "open_library",
    worksByIsbn: vi.fn(worksByIsbn),
  } as unknown as MediaProvider & {
    worksByIsbn: ReturnType<typeof vi.fn>;
  };
}

describe("askBookFallback (SAG-67)", () => {
  it("keeps Google's order and opens each book on Open Library when its ISBN finds one work", async () => {
    const library = openLibrary();
    const answer = await askBookFallback(
      {
        fallback: google(),
        openLibrary: library,
        openLibraryFailed: false,
        log: () => undefined,
      },
      { query: "dune", includeAdult: false },
    );

    expect(answer.failed).toBe(false);
    expect(answer.books.map((entry) => [entry.volumeId, entry.opens])).toEqual([
      ["withWork0001", { openLibraryId: "OL893414W" }],
      ["noWork000001", { none: "not_in_open_library" }],
      ["noIsbn000001", { none: "no_isbn" }],
      ["twoWorks0001", { none: "not_in_open_library" }],
    ]);
    // Every ISBN once, in one request.
    expect(library.worksByIsbn).toHaveBeenCalledTimes(1);
    expect(library.worksByIsbn.mock.calls[0]?.[0]).toEqual([
      "9780441172719",
      "9786071234568",
      "9780593099322",
      "9780000000002",
    ]);
  });

  it("says Open Library is down when it failed the search or fails the lookup", async () => {
    const library = openLibrary();
    const failedBefore = await askBookFallback(
      {
        fallback: google(),
        openLibrary: library,
        openLibraryFailed: true,
        log: () => undefined,
      },
      { query: "dune", includeAdult: false },
    );
    const failing = await askBookFallback(
      {
        fallback: google(),
        openLibrary: openLibrary(async () => {
          throw new ProviderError("open_library", "timeout");
        }),
        openLibraryFailed: false,
        log: () => undefined,
      },
      { query: "dune", includeAdult: false },
    );

    // Open Library failed this search: it is not asked again.
    expect(library.worksByIsbn).not.toHaveBeenCalled();
    for (const answer of [failedBefore, failing]) {
      expect(answer.books.map((entry) => entry.opens)).toEqual([
        { none: "open_library_down" },
        { none: "open_library_down" },
        { none: "no_isbn" },
        { none: "open_library_down" },
      ]);
    }
  });

  it("does not ask Open Library when no book has an ISBN", async () => {
    const library = openLibrary();
    await askBookFallback(
      {
        fallback: google(async () => [book("noIsbn000001", [])]),
        openLibrary: library,
        openLibraryFailed: false,
        log: () => undefined,
      },
      { query: "notes", includeAdult: false },
    );

    expect(library.worksByIsbn).not.toHaveBeenCalled();
  });

  it("says a book is not on Open Library when this deployment has Open Library off", async () => {
    const answer = await askBookFallback(
      {
        fallback: google(),
        openLibrary: null,
        openLibraryFailed: false,
        log: () => undefined,
      },
      { query: "dune", includeAdult: false },
    );

    expect(answer.books.map((entry) => entry.opens)).toEqual([
      { none: "not_in_open_library" },
      { none: "not_in_open_library" },
      { none: "no_isbn" },
      { none: "not_in_open_library" },
    ]);
  });

  it("logs each call, and the quota on a line of its own", async () => {
    const logs: string[] = [];
    let now = 1000;
    const answered = await askBookFallback(
      {
        fallback: google(async () => {
          now += 120;
          return [];
        }),
        openLibrary: null,
        openLibraryFailed: false,
        log: (line) => logs.push(line),
        now: () => now,
      },
      { query: "dune", includeAdult: false },
    );
    const quota = await askBookFallback(
      {
        fallback: google(async () => {
          throw new ProviderError("google_books", "http", 429);
        }),
        openLibrary: null,
        openLibraryFailed: false,
        log: (line) => logs.push(line),
        now: () => now,
      },
      { query: "dune", includeAdult: false },
    );

    expect(answered).toEqual({ books: [], failed: false });
    expect(quota).toEqual({ books: [], failed: true });
    expect(logs.map((line) => JSON.parse(line))).toEqual([
      {
        event: "search.provider",
        provider: "google_books",
        ms: 120,
        ok: true,
        queryLength: 4,
        type: "book",
      },
      {
        event: "search.provider",
        provider: "google_books",
        ms: 0,
        ok: false,
        queryLength: 4,
        type: "book",
      },
      { event: "search.google_books_quota", status: 429 },
    ]);
    // Never the text that was searched.
    expect(logs.join("")).not.toContain("dune");
  });

  it("does not log the quota for another failure", async () => {
    const logs: string[] = [];
    await askBookFallback(
      {
        fallback: google(async () => {
          throw new ProviderError("google_books", "http", 503);
        }),
        openLibrary: null,
        openLibraryFailed: false,
        log: (line) => logs.push(line),
      },
      { query: "dune", includeAdult: false },
    );

    expect(logs.join("\n")).not.toContain("quota");
  });

  it("passes the adult setting of the person on to Google", async () => {
    const fallback = google();
    for (const includeAdult of [false, true]) {
      await askBookFallback(
        {
          fallback,
          openLibrary: null,
          openLibraryFailed: false,
          log: () => undefined,
        },
        { query: "dune", includeAdult },
      );
    }

    expect(
      vi.mocked(fallback.search).mock.calls.map((call) => call[1].includeAdult),
    ).toEqual([false, true]);
  });

  it("gives Google and Open Library a deadline each", async () => {
    const fallback = google();
    const library = openLibrary();
    await askBookFallback(
      {
        fallback,
        openLibrary: library,
        openLibraryFailed: false,
        log: () => undefined,
        deadlineMs: 5,
      },
      { query: "dune", includeAdult: false },
    );

    const googleSignal = vi.mocked(fallback.search).mock.calls[0]?.[1].signal;
    const librarySignal = library.worksByIsbn.mock.calls[0]?.[1].signal;
    expect(googleSignal).toBeInstanceOf(AbortSignal);
    expect(librarySignal).toBeInstanceOf(AbortSignal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(googleSignal?.aborted).toBe(true);
    expect(librarySignal?.aborted).toBe(true);
  });
});
