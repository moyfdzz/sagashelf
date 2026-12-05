import { describe, expect, it, vi } from "vitest";

import type { LocalHit } from "../db/search-local";
import type { GoogleBooksClient } from "../providers/google-books";
import { ProviderError } from "../providers/http";
import type {
  MediaKind,
  MediaProvider,
  NormalizedMedia,
  ProviderId,
} from "../providers/types";
import { createSearchCache } from "./cache";
import { enoughLocalHits, runSearch, type SearchDeps } from "./pipeline";

function media(title: string, id: string, year = 2000): NormalizedMedia {
  return {
    type: "movie",
    title,
    originalTitle: null,
    year,
    synopsis: { es: `Sobre ${title}` },
    imageUrl: null,
    status: "unknown",
    popularity: 1,
    externalId: { provider: "tmdb", id },
  };
}

function hit(overrides: Partial<LocalHit> = {}): LocalHit {
  return {
    id: "local-1",
    type: "movie",
    title: "Dune",
    originalTitle: null,
    titles: {},
    year: 2021,
    creators: [],
    synopsis: {},
    imageUrl: null,
    popularity: 5,
    provider: "tmdb",
    externalId: "movie/1",
    exact: false,
    similarity: 0.9,
    ...overrides,
  };
}

function provider(
  id: ProviderId,
  search: MediaProvider["search"],
  types: MediaKind[] = ["movie", "series", "anime"],
): MediaProvider {
  return {
    id,
    capabilities: { types, parts: false, trending: false },
    attribution: { name: id, url: "https://example.test", notice: "" },
    search,
    getById: async () => null,
    getParts: async () => [],
  };
}

/** A cache in memory, plus a way to count how often it was read and written. */
function memoryCache() {
  const store = new Map<string, Response>();
  const raw = {
    match: vi.fn(async (request: Request) => store.get(request.url)?.clone()),
    put: vi.fn(async (request: Request, response: Response) => {
      store.set(request.url, response);
    }),
  };
  return { cache: createSearchCache(raw as unknown as Cache), raw };
}

function setup(overrides: Partial<SearchDeps> = {}) {
  const logs: string[] = [];
  const { cache, raw } = memoryCache();
  const deps: SearchDeps = {
    searchLocal: vi.fn(async () => []),
    providers: [],
    cache,
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { deps, logs, raw };
}

const ask = (query: string, type?: "movie", includeAdult = false) => ({
  query,
  type,
  locale: "es" as const,
  includeAdult,
});

describe("runSearch", () => {
  it("does not search for text that is too short", async () => {
    const { deps } = setup();

    const response = await runSearch(deps, ask(" a "));

    expect(response).toEqual({
      results: [],
      failed: [],
      fallback: [],
      source: "short",
    });
    expect(deps.searchLocal).not.toHaveBeenCalled();
  });

  it("answers from the database alone when it has enough good hits", async () => {
    const search = vi.fn(async () => [media("Never", "movie/99")]);
    const hits = Array.from({ length: enoughLocalHits }, (_, index) =>
      hit({
        id: `l${index}`,
        externalId: `movie/${index}`,
        title: `Dune ${index}`,
      }),
    );
    const { deps } = setup({
      searchLocal: vi.fn(async () => hits),
      providers: [provider("tmdb", search)],
    });

    const response = await runSearch(deps, ask("dune"));

    expect(response.source).toBe("local");
    expect(response.results).toHaveLength(enoughLocalHits);
    expect(search).not.toHaveBeenCalled();
  });

  it("keeps how the database matched a title, so a title shown in another language ranks first", async () => {
    const { deps } = setup({
      searchLocal: vi.fn(async () => [
        hit({ id: "l1", title: "El resplandor", exact: true, similarity: 1 }),
      ]),
      providers: [
        provider(
          "tmdb",
          vi.fn(async () => [
            media("The Shining Hour", "movie/2"),
            media("El resplandor", "movie/3"),
          ]),
        ),
      ],
    });

    const response = await runSearch(deps, ask("the shining"));

    expect(response.results[0]).toMatchObject({ id: "l1" });
  });

  it("names the title of the other language that matched, on a title from the database only (SAG-49)", async () => {
    const { deps } = setup({
      searchLocal: vi.fn(async () => [
        hit({
          id: "l1",
          title: "El resplandor",
          titles: { es: "El resplandor", en: "The Shining" },
          exact: true,
          similarity: 1,
        }),
      ]),
      providers: [
        provider(
          "tmdb",
          vi.fn(async () => [media("The Shining Hour", "movie/2")]),
        ),
      ],
    });

    const response = await runSearch(deps, ask("the shining"));

    expect(response.results.map((r) => [r.title, r.otherTitle])).toEqual([
      ["El resplandor", { text: "The Shining", lang: "en" }],
      ["The Shining Hour", undefined],
    ]);
  });

  it("asks the providers when the database has too few good hits", async () => {
    const search = vi.fn(async () => [media("Dune", "movie/7")]);
    const { deps } = setup({
      searchLocal: vi.fn(async () => [hit({ similarity: 0.2 })]),
      providers: [provider("tmdb", search)],
    });

    const response = await runSearch(deps, ask("dune"));

    expect(response.source).toBe("providers");
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("gives the database the typed query, and a provider its own form", async () => {
    const search = vi.fn<MediaProvider["search"]>(async () => []);
    const { deps } = setup({ providers: [provider("tmdb", search)] });

    await runSearch(deps, ask("  Pokémon   GO "));

    expect(deps.searchLocal).toHaveBeenCalledWith(
      "  Pokémon   GO ",
      undefined,
      "es",
    );
    expect(search.mock.calls[0][0]).toBe("pokemon go");
  });

  it("keeps an answer by what the providers were asked (SAG-286)", async () => {
    const search = vi.fn<MediaProvider["search"]>(async () => []);
    const { deps } = setup({ providers: [provider("tmdb", search)] });

    // The two compare as the same text, and the providers are asked two different ones.
    await runSearch(deps, ask("Ёлки"));
    await runSearch(deps, ask("Елки"));
    // These two are asked the same.
    await runSearch(deps, ask("Pokémon"));
    await runSearch(deps, ask("pokemon"));

    expect(search.mock.calls.map(([query]) => query)).toEqual([
      "ёлки",
      "елки",
      "pokemon",
    ]);
  });

  it("does not merge titles that differ only by a mark (SAG-286)", async () => {
    const { deps } = setup({
      providers: [
        provider("tmdb", async () => [
          media("ガス", "movie/1"),
          media("カス", "movie/2"),
        ]),
      ],
    });

    const response = await runSearch(deps, ask("ガス"));

    expect(response.results.map((result) => result.title)).toEqual([
      "ガス",
      "カス",
    ]);
  });

  it("serves a repeated search from the cache without asking a provider", async () => {
    const search = vi.fn(async () => [media("Dune", "movie/7")]);
    const { deps } = setup({ providers: [provider("tmdb", search)] });

    const first = await runSearch(deps, ask("dune"));
    const second = await runSearch(deps, ask("dune"));

    expect(first.source).toBe("providers");
    expect(second.source).toBe("cache");
    expect(search).toHaveBeenCalledTimes(1);
    expect(second.results.map((r) => r.title)).toEqual(["Dune"]);
  });

  it("keeps an empty answer too, so a search with no results is not repeated", async () => {
    const search = vi.fn(async () => []);
    const { deps } = setup({ providers: [provider("tmdb", search)] });

    await runSearch(deps, ask("zzzzzz"));
    const again = await runSearch(deps, ask("zzzzzz"));

    expect(again.source).toBe("cache");
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("merges the database and the providers, and the database copy keeps its id", async () => {
    const search = vi.fn(async () => [
      media("Dune", "movie/1", 2021),
      media("Dune Part Two", "movie/2", 2024),
    ]);
    const { deps } = setup({
      searchLocal: vi.fn(async () => [hit({ similarity: 0.3 })]),
      providers: [provider("tmdb", search)],
    });

    const response = await runSearch(deps, ask("dune"));

    expect(response.results.map((r) => [r.title, r.id])).toEqual([
      ["Dune", "local-1"],
      ["Dune Part Two", null],
    ]);
  });

  it("keeps the answers of the providers that are up when one fails", async () => {
    const down = provider("open_library", async () => {
      throw new ProviderError("open_library", "timeout");
    });
    const up = provider("tmdb", async () => [media("Dune", "movie/1")]);
    const { deps } = setup({ providers: [down, up] });

    const response = await runSearch(deps, ask("dune"));

    expect(response.results.map((r) => r.title)).toEqual(["Dune"]);
    expect(response.failed).toEqual(["open_library"]);
  });

  it("does not keep a partial answer in the cache", async () => {
    const down = provider("open_library", async () => {
      throw new ProviderError("open_library", "timeout");
    });
    const up = provider("tmdb", async () => [media("Dune", "movie/1")]);
    const { deps, raw } = setup({ providers: [down, up] });

    await runSearch(deps, ask("dune"));

    expect(raw.put).not.toHaveBeenCalled();
  });

  it("never waits longer than the deadline for a slow provider", async () => {
    const slow = provider(
      "open_library",
      () => new Promise<NormalizedMedia[]>(() => undefined),
    );
    const fast = provider("tmdb", async () => [media("Dune", "movie/1")]);
    const { deps } = setup({ providers: [slow, fast], deadlineMs: 30 });

    const started = Date.now();
    const response = await runSearch(deps, ask("dune"));

    expect(Date.now() - started).toBeLessThan(1000);
    expect(response.results.map((r) => r.title)).toEqual(["Dune"]);
    expect(response.failed).toEqual(["open_library"]);
  });

  it("still searches the providers when the database fails", async () => {
    const search = vi.fn(async () => [media("Dune", "movie/1")]);
    const { deps, logs } = setup({
      searchLocal: vi.fn(async () => {
        throw new Error("secret connection string");
      }),
      providers: [provider("tmdb", search)],
    });

    const response = await runSearch(deps, ask("dune"));

    expect(response.results).toHaveLength(1);
    expect(logs.join("")).toContain("search.local_failed");
    expect(logs.join("")).not.toContain("secret");
  });

  it("answers with nothing, and does not fail, when there is no database and no provider", async () => {
    const { deps } = setup({
      searchLocal: vi.fn(async () => {
        throw new Error("no database");
      }),
    });

    const response = await runSearch(deps, ask("dune"));

    expect(response.results).toEqual([]);
    expect(response.failed).toEqual([]);
  });

  it("logs how long each provider took, and never the text that was searched", async () => {
    const { deps, logs } = setup({
      providers: [provider("tmdb", async () => [media("Dune", "movie/1")])],
    });

    await runSearch(deps, ask("my private query"));

    const events = logs.map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({
        event: "search.provider",
        provider: "tmdb",
        ok: true,
        type: "all",
        queryLength: "my private query".length,
      }),
    ]);
    expect(typeof events[0].ms).toBe("number");
    expect(logs.join("")).not.toContain("private");
  });

  it("only asks the providers that cover the type", async () => {
    const books = vi.fn(async () => []);
    const films = vi.fn(async () => []);
    const { deps } = setup({
      providers: [
        provider("open_library", books, ["book"]),
        provider("tmdb", films, ["movie"]),
      ],
    });

    await runSearch(deps, ask("dune", "movie"));

    expect(books).not.toHaveBeenCalled();
    expect(films).toHaveBeenCalledTimes(1);
  });
});

describe("the adult setting of the person who searches (SAG-70)", () => {
  const erotic = { ...media("Dune erotica", "manga-1"), adult: true };
  const plain = media("Dune", "movie/1");

  const rating = (search: MediaProvider["search"]): MediaProvider => {
    const base = provider("mangadex", search, ["manga"]);
    return {
      ...base,
      capabilities: { ...base.capabilities, adultRatings: true },
    };
  };

  it("tells the providers, and keeps two answers when a provider rates its titles", async () => {
    const search = vi.fn<MediaProvider["search"]>(async () => [plain]);
    const { deps, raw } = setup({ providers: [rating(search)] });

    await runSearch(deps, ask("dune", undefined, true));
    await runSearch(deps, ask("dune", undefined, false));

    expect(
      search.mock.calls.map(([, options]) => options.includeAdult),
    ).toEqual([true, false]);
    const addresses = raw.put.mock.calls.map(([request]) => request.url);
    expect(addresses).toHaveLength(2);
    expect(addresses[0]).toContain("adult=1");
    expect(addresses[1]).toContain("adult=0");
  });

  it("shares one answer when no provider of the search rates its titles", async () => {
    const tmdb = vi.fn<MediaProvider["search"]>(async () => [plain]);
    const manga = vi.fn<MediaProvider["search"]>(async () => []);
    const { deps } = setup({
      providers: [provider("tmdb", tmdb), rating(manga)],
    });

    await runSearch(deps, ask("dune", "movie", true));
    const second = await runSearch(deps, ask("dune", "movie", false));

    expect(tmdb).toHaveBeenCalledTimes(1);
    expect(second.source).toBe("cache");
  });

  it("drops a title rated adult that a provider sends to a person who has it off", async () => {
    const { deps } = setup({
      providers: [provider("mangadex", async () => [plain, erotic])],
    });

    const off = await runSearch(deps, ask("dune"));

    expect(off.results.map((result) => result.title)).toEqual(["Dune"]);
  });

  it("keeps it for a person who turned it on", async () => {
    const { deps } = setup({
      providers: [provider("mangadex", async () => [plain, erotic])],
    });

    const on = await runSearch(deps, ask("dune", undefined, true));

    expect(on.results.map((result) => result.title)).toContain("Dune erotica");
  });
});

describe("the Google Books fallback of the book search (SAG-67)", () => {
  const googleBook = {
    volumeId: "B1hSG45JCX4C",
    title: "Dune",
    authors: ["Frank Herbert"],
    year: 1990,
    isbns: [],
    coverFile: null,
  };

  function book(title: string, id: string): NormalizedMedia {
    return {
      ...media(title, id),
      type: "book",
      externalId: { provider: "open_library", id },
    };
  }

  function books(search: MediaProvider["search"]) {
    return provider("open_library", search, ["book"]);
  }

  function fallback() {
    return {
      search: vi.fn<GoogleBooksClient["search"]>(async () => [googleBook]),
    };
  }

  const askBook = (query: string, type: "book" | "movie" | undefined) => ({
    query,
    type,
    locale: "es" as const,
    includeAdult: false,
  });

  it("asks Google when Open Library found nothing, and shows its books apart", async () => {
    const google = fallback();
    const { deps } = setup({
      providers: [books(async () => [])],
      bookFallback: google,
    });

    const response = await runSearch(deps, askBook("dune", "book"));

    expect(google.search).toHaveBeenCalledTimes(1);
    expect(vi.mocked(google.search).mock.calls[0]?.[0]).toBe("dune");
    expect(response.results).toEqual([]);
    expect(response.fallback).toEqual([
      { ...googleBook, opens: { none: "no_isbn" } },
    ]);
    expect(response.failed).toEqual([]);
  });

  it("asks Google when Open Library is down, even with titles of our own", async () => {
    const google = fallback();
    const { deps } = setup({
      searchLocal: vi.fn(async () => [
        hit({ type: "book", provider: "open_library", externalId: "OL1W" }),
      ]),
      providers: [
        books(async () => {
          throw new ProviderError("open_library", "http", 503);
        }),
      ],
      bookFallback: google,
    });

    const response = await runSearch(deps, askBook("dune", "book"));

    expect(response.results).toHaveLength(1);
    expect(response.fallback).toHaveLength(1);
    expect(response.failed).toEqual(["open_library"]);
  });

  it("does not ask Google when Open Library answered, or for another tab", async () => {
    const google = fallback();
    const { deps } = setup({
      providers: [
        books(async () => [book("Dune", "OL893414W")]),
        provider("tmdb", async () => []),
      ],
      bookFallback: google,
    });

    const answered = await runSearch(deps, askBook("dune", "book"));
    const allTab = await runSearch(deps, askBook("qzxw", undefined));
    const movies = await runSearch(deps, askBook("qzxw", "movie"));

    expect(google.search).not.toHaveBeenCalled();
    for (const response of [answered, allTab, movies]) {
      expect(response.fallback).toEqual([]);
    }
  });

  it("asks Google when the cached answer of Open Library is empty, and never caches Google", async () => {
    const google = fallback();
    const { deps, raw } = setup({
      providers: [books(async () => [])],
      bookFallback: google,
    });

    const first = await runSearch(deps, askBook("dune", "book"));
    const second = await runSearch(deps, askBook("dune", "book"));

    expect(first.source).toBe("providers");
    expect(second.source).toBe("cache");
    expect(second.fallback).toHaveLength(1);
    expect(google.search).toHaveBeenCalledTimes(2);
    // What was cached is the answer of Open Library alone.
    expect(raw.put).toHaveBeenCalledTimes(1);
    const kept = await (raw.put.mock.calls[0]?.[1] as Response).clone().text();
    expect(kept).toBe(JSON.stringify({ results: [] }));
    expect(kept).not.toContain("B1hSG45JCX4C");
  });

  it("adds Google to the sources that failed when it does not answer", async () => {
    const { deps } = setup({
      providers: [books(async () => [])],
      bookFallback: {
        search: async () => {
          throw new ProviderError("google_books", "timeout");
        },
      },
    });

    const response = await runSearch(deps, askBook("dune", "book"));

    expect(response.fallback).toEqual([]);
    expect(response.failed).toEqual(["google_books"]);
  });

  it("gives Google the adult setting of the person who searches", async () => {
    const google = fallback();
    const { deps } = setup({
      providers: [books(async () => [])],
      bookFallback: google,
    });

    await runSearch(deps, { ...askBook("dune", "book"), includeAdult: true });
    await runSearch(deps, askBook("dune", "book"));

    expect(
      vi.mocked(google.search).mock.calls.map((call) => call[1].includeAdult),
    ).toEqual([true, false]);
  });

  it("does nothing more without a key", async () => {
    const { deps } = setup({ providers: [books(async () => [])] });

    const response = await runSearch(deps, askBook("dune", "book"));

    expect(response).toMatchObject({ results: [], failed: [], fallback: [] });
  });
});

// A title found by its name in the other language, which the provider sent with it (SAG-318).
describe("a provider's title found by its name in the other language (SAG-318)", () => {
  const heist = (): NormalizedMedia => ({
    ...media("La casa de papel", "tv/71446", 2017),
    type: "series",
    originalTitle: null,
    titles: { en: "Money Heist" },
    popularity: 30,
  });

  function searchFor(results: () => NormalizedMedia[]) {
    const search = vi.fn<MediaProvider["search"]>(async () => results());
    return setup({
      searchLocal: vi.fn(async () => [
        hit({
          title: "Tower Heist",
          externalId: "movie/59108",
          similarity: 0.33,
        }),
      ]),
      providers: [
        provider("tmdb", search),
        provider(
          "open_library",
          async () => [
            { ...media("Money Heist Trivia", "OL1W", 2021), type: "book" },
            { ...media("Lunch Money Heist", "OL2W", 2021), type: "book" },
          ],
          ["book"],
        ),
      ],
    });
  }

  it("puts it first and names it in parentheses, before closer names that are not it", async () => {
    const { deps } = searchFor(() => [media("Berlín", "tv/2", 2023), heist()]);

    const response = await runSearch(deps, ask("Money Heist"));

    expect(
      response.results.map((result) => [result.title, result.otherTitle]),
    ).toEqual([
      ["La casa de papel", { text: "Money Heist", lang: "en" }],
      ["Money Heist Trivia", undefined],
      ["Lunch Money Heist", undefined],
      ["Tower Heist", undefined],
      ["Berlín", undefined],
    ]);
  });

  it("does the same when the answer comes from the cache", async () => {
    const { deps } = searchFor(() => [heist()]);

    await runSearch(deps, ask("Money Heist"));
    const again = await runSearch(deps, ask("money heist"));

    expect(again.source).toBe("cache");
    expect(again.results[0]).toMatchObject({
      title: "La casa de papel",
      otherTitle: { text: "Money Heist", lang: "en" },
    });
  });

  it("says nothing in parentheses when the query matched the name shown", async () => {
    const { deps } = searchFor(() => [heist()]);

    const response = await runSearch(deps, ask("La casa de papel"));

    expect(response.results[0].title).toBe("La casa de papel");
    expect(response.results[0].otherTitle).toBeUndefined();
  });
});
