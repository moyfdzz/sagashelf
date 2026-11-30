import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { createGoogleBooksClientWithKey } from "../providers/google-books";
import { createMangadexProviderWithDefaults } from "../providers/mangadex";
import { createOpenLibraryProviderWithDefaults } from "../providers/open-library";
import { createTmdbProviderWithToken } from "../providers/tmdb";
import { mangadexHandlers } from "../testing/mangadex";
import { mswServer } from "../testing/msw";
import {
  fakeGoogleBooksKey,
  googleBooksHandlers,
} from "../testing/google-books";
import { openLibraryBase, openLibraryHandlers } from "../testing/open-library";
import { tmdbHandlers, type SeenRequest } from "../testing/tmdb";
import { createSearchCache } from "./cache";
import { runSearch } from "./pipeline";

// No pauses between retries, so the tests are quick.
const fast = { sleep: async () => undefined, retries: 1 };

/** Runs a search with the three real providers and says what each one was asked over HTTP. */
async function search(query: string) {
  const tmdb: SeenRequest[] = [];
  const openLibrary: SeenRequest[] = [];
  const mangadex: SeenRequest[] = [];
  mswServer.use(
    ...tmdbHandlers(tmdb),
    ...openLibraryHandlers(openLibrary),
    ...mangadexHandlers(mangadex),
  );
  const searchLocal = vi.fn(async () => []);

  await runSearch(
    {
      searchLocal,
      providers: [
        createTmdbProviderWithToken("demo-token", fast),
        createOpenLibraryProviderWithDefaults(fast),
        createMangadexProviderWithDefaults(fast),
      ],
      cache: createSearchCache(null),
      log: () => undefined,
    },
    { query, type: undefined, locale: "en", includeAdult: false },
  );

  const sent = (seen: SeenRequest[], name: string) => [
    ...new Set(
      seen.flatMap((request) => request.url.searchParams.get(name) ?? []),
    ),
  ];
  return {
    local: searchLocal.mock.calls,
    tmdb: sent(tmdb, "query"),
    openLibrary: sent(openLibrary, "q"),
    mangadex: sent(mangadex, "title"),
  };
}

describe("what each provider receives (SAG-286)", () => {
  it.each([
    ["Latin accents go", "  Pokémon   GO ", "pokemon go"],
    ["Latin full width becomes plain", "Ｄｕｎｅ", "dune"],
    ["Japanese keeps its voicing marks", "ドラゴンボール", "ドラゴンボール"],
    [
      "Korean typed in separate letters is put together",
      "원피스".normalize("NFD"),
      "원피스",
    ],
    ["Thai keeps its vowels and tones", "น้ำตาลแดง", "น้ำตาลแดง"],
    ["Hindi keeps its vowels", "दंगल", "दंगल"],
    ["Russian keeps its short i", "Мой сосед Тоторо", "мой сосед тоторо"],
    ["Greek keeps its accents", "Κυνόδοντας", "κυνόδοντας"],
    ["Arabic keeps its hamza", "أحلام", "أحلام"],
  ])("%s", async (_, typed, expected) => {
    const asked = await search(typed);

    expect(asked.tmdb).toEqual([expected]);
    expect(asked.openLibrary).toEqual([expected]);
    expect(asked.mangadex).toEqual([expected]);
  });

  it("gives the database the query as it was typed", async () => {
    const asked = await search("น้ำตาลแดง");

    expect(asked.local).toEqual([["น้ำตาลแดง", undefined, "en"]]);
  });
});

describe("the book search with Google Books as its fallback (SAG-67, contract)", () => {
  function bookSearch(query: string) {
    return runSearch(
      {
        searchLocal: async () => [],
        providers: [createOpenLibraryProviderWithDefaults(fast)],
        cache: createSearchCache(null),
        bookFallback: createGoogleBooksClientWithKey(fakeGoogleBooksKey, fast),
        log: () => undefined,
      },
      { query, type: "book", locale: "es", includeAdult: false },
    );
  }

  it("still answers a book search from Google Books when Open Library is down", async () => {
    const asked: string[] = [];
    mswServer.use(
      http.get(`${openLibraryBase}/search.json`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("q") ?? "");
        return HttpResponse.json({}, { status: 503 });
      }),
      ...googleBooksHandlers(),
    );

    const response = await bookSearch("dune");

    // Open Library failed this search, so its ISBNs are not asked of it again.
    expect(asked.every((q) => q === "dune")).toBe(true);

    expect(response.failed).toEqual(["open_library"]);
    expect(response.fallback.map((book) => [book.title, book.opens])).toEqual([
      ["Dune", { none: "open_library_down" }],
      ["Un libro raro", { none: "open_library_down" }],
      ["Apuntes sin ISBN", { none: "no_isbn" }],
    ]);
  });

  it("opens a book Open Library did not find by name on its page there, found by ISBN", async () => {
    const openLibrary: SeenRequest[] = [];
    mswServer.use(
      ...openLibraryHandlers(openLibrary),
      ...googleBooksHandlers(),
    );

    const response = await bookSearch("qzxwvkjhgfdsa");

    expect(response.results).toEqual([]);
    expect(response.fallback.map((book) => [book.title, book.opens])).toEqual([
      ["Dune", { openLibraryId: "OL893414W" }],
      ["Un libro raro", { none: "not_in_open_library" }],
      ["Apuntes sin ISBN", { none: "no_isbn" }],
    ]);
    expect(
      openLibrary.map((request) => request.url.searchParams.get("q")),
    ).toEqual(["qzxwvkjhgfdsa", "isbn:(9780441172719 OR 9786071234568)"]);
  });
});
