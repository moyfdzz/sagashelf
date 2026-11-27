import { describe, expect, it, vi } from "vitest";

import { createMangadexProviderWithDefaults } from "../providers/mangadex";
import { createOpenLibraryProviderWithDefaults } from "../providers/open-library";
import { createTmdbProviderWithToken } from "../providers/tmdb";
import { mangadexHandlers } from "../testing/mangadex";
import { mswServer } from "../testing/msw";
import { openLibraryHandlers } from "../testing/open-library";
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
