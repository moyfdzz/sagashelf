import type { LocalHit } from "../db/search-local";
import type { GoogleBooksClient } from "../providers/google-books";
import { searchAll } from "../providers/search-all";
import type { Locale, MediaProvider, ProviderId } from "../providers/types";
import type { SearchCache } from "./cache";
import { askBookFallback, type FallbackBook } from "./fallback";
import {
  mergeResults,
  rankResults,
  toResult,
  withOtherTitle,
  type SearchResult,
} from "./merge";
import {
  normalizeQuery,
  providerQuery,
  queryMinLength,
  type SearchType,
} from "./normalize";
import { matchedOtherTitle } from "./other-title";

/** Titles that match this well count as "good hits" that need no provider. */
const goodSimilarity = 0.6;
/** This many good hits from the database answer the search without asking a provider. */
export const enoughLocalHits = 5;

type SearchResponse = {
  results: SearchResult[];
  /** Providers that did not answer in time or failed. The results are then incomplete. */
  failed: ProviderId[];
  /**
   * Books only Google Books found, asked when Open Library failed or found nothing (SAG-67). They
   * are shown apart, in Google's order, and never cached or saved (ADR-073).
   */
  fallback: FallbackBook[];
  /** Where the answer came from, for the metrics and for tests. */
  source: "short" | "local" | "cache" | "providers";
};

export type SearchDeps = {
  /** Gets the query as it was typed: it writes it in the forms the database needs. */
  searchLocal: (
    query: string,
    type: SearchType | undefined,
    locale: Locale,
  ) => Promise<LocalHit[]>;
  providers: readonly MediaProvider[];
  cache: SearchCache;
  /** Google Books, for the book search only, or null when this deployment has no key (SAG-67). */
  bookFallback?: GoogleBooksClient | null;
  deadlineMs?: number;
  fallbackDeadlineMs?: number;
  /** One line per event, as JSON. Never the text that was searched. */
  log?: (line: string) => void;
};

function localToResult(
  hit: LocalHit,
  locale: Locale,
  query: string,
): SearchResult {
  const result = toResult(
    {
      type: hit.type,
      title: hit.title,
      originalTitle: hit.originalTitle,
      year: hit.year,
      creators: hit.creators,
      synopsis: hit.synopsis,
      imageUrl: hit.imageUrl,
      status: "unknown",
      popularity: hit.popularity,
      externalId: { provider: hit.provider, id: hit.externalId },
    },
    locale,
    "local",
    hit.id,
  );
  const otherTitle = matchedOtherTitle(query, locale, hit);
  return {
    ...result,
    match: { exact: hit.exact, similarity: hit.similarity },
    ...(otherTitle ? { otherTitle } : {}),
  };
}

/**
 * The search, in the order of ADR-004: our own database first, then the cache, then the
 * providers in parallel. A part that fails (the database, the cache, one provider) is skipped
 * and the others still answer. What the providers send is not stored here: a title is saved when
 * somebody opens it or adds it.
 */
export async function runSearch(
  deps: SearchDeps,
  input: {
    query: string;
    type: SearchType | undefined;
    locale: Locale;
    /** Whether the person who searches turned adult material on (SAG-70). Off for a visitor. */
    includeAdult: boolean;
  },
): Promise<SearchResponse> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const { type, locale, includeAdult } = input;
  const normalized = normalizeQuery(input.query);
  if ([...normalized].length < queryMinLength) {
    return { results: [], failed: [], fallback: [], source: "short" };
  }

  let hits: LocalHit[] = [];
  try {
    hits = await deps.searchLocal(input.query, type, locale);
  } catch (error) {
    // Without the database the search still goes to the providers.
    log(
      JSON.stringify({
        event: "search.local_failed",
        error: (error as Error).name,
      }),
    );
  }
  const local = hits.map((hit) => localToResult(hit, locale, input.query));

  const good = hits.filter(
    (hit) => hit.exact || hit.similarity >= goodSimilarity,
  );
  if (good.length >= enoughLocalHits) {
    return {
      results: rankResults(local, normalized),
      failed: [],
      fallback: [],
      source: "local",
    };
  }

  // Two answers are kept only where they can differ: when a provider that covers this search
  // rates its titles. A movie search asks TMDB the same either way, so both share one answer.
  const rated = deps.providers.some(
    (provider) =>
      provider.capabilities.adultRatings === true &&
      (type === undefined || provider.capabilities.types.includes(type)),
  );
  // The providers are not asked the text that is compared (SAG-286), and an answer is kept by what
  // they were asked.
  const asked = providerQuery(input.query);
  const key = {
    query: asked,
    type,
    locale,
    adult: includeAdult && rated,
  };
  // Google Books answers a book search that has nothing else to show, or whose Open Library failed.
  const withFallback = async (
    response: Omit<SearchResponse, "fallback">,
  ): Promise<SearchResponse> => {
    const openLibraryFailed = response.failed.includes("open_library");
    if (
      type !== "book" ||
      !deps.bookFallback ||
      (response.results.length > 0 && !openLibraryFailed)
    ) {
      return { ...response, fallback: [] };
    }
    const answer = await askBookFallback(
      {
        fallback: deps.bookFallback,
        openLibrary:
          deps.providers.find((provider) => provider.id === "open_library") ??
          null,
        openLibraryFailed,
        deadlineMs: deps.fallbackDeadlineMs,
        log,
      },
      { query: asked, includeAdult },
    );
    return {
      ...response,
      failed: answer.failed
        ? [...response.failed, "google_books"]
        : response.failed,
      fallback: answer.books,
    };
  };

  // The name a provider's title matched in the other language, for the order and the page (SAG-318).
  const named = (results: readonly SearchResult[]) =>
    results.map((result) => withOtherTitle(result, input.query, locale));

  const cached = await deps.cache.get(key);
  if (cached) {
    return withFallback({
      results: rankResults(
        mergeResults(local, named(cached.results)),
        normalized,
      ),
      failed: [],
      source: "cache",
    });
  }

  const outcome = await searchAll(
    deps.providers,
    asked,
    { type, locale, includeAdult },
    { deadlineMs: deps.deadlineMs },
  );
  for (const timing of outcome.timings) {
    log(
      JSON.stringify({
        event: "search.provider",
        provider: timing.provider,
        ms: timing.ms,
        ok: timing.ok,
        queryLength: asked.length,
        type: type ?? "all",
      }),
    );
  }

  // A provider asks for adult titles only when told to; this is the second guard, so a title its
  // source rates as adult never reaches a person who has the setting off.
  const fromProviders = outcome.results
    .filter(({ item }) => includeAdult || item.adult !== true)
    .map(({ item }) => toResult(item, locale, "provider"));
  // Only a complete answer is kept: a partial one would hide the titles of the provider that failed.
  if (outcome.failures.length === 0 && deps.providers.length > 0) {
    await deps.cache.put(key, { results: fromProviders });
  }

  return withFallback({
    results: rankResults(mergeResults(local, named(fromProviders)), normalized),
    failed: outcome.failures.map((failure) => failure.provider),
    source: "providers",
  });
}
