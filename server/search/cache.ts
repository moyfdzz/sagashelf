import type { Locale } from "../providers/types";
import type { SearchResult } from "./merge";
import type { SearchType } from "./normalize";

/** How long an answer is kept: a day, and an hour when the answer was empty (ADR-004). */
export const cacheTtlSeconds = 24 * 60 * 60;
export const negativeCacheTtlSeconds = 60 * 60;

/** What the cache keeps: the answer of the providers to one query. */
type CachedAnswer = { results: SearchResult[] };

/**
 * What one answer depends on. `adult` is whether the person who searched turned adult material on
 * (SAG-70): the providers are asked for more titles then, so the two answers are kept apart.
 */
type CacheKey = {
  query: string;
  type: SearchType | undefined;
  locale: Locale;
  adult: boolean;
};

export type SearchCache = {
  get(key: CacheKey): Promise<CachedAnswer | null>;
  put(key: CacheKey, answer: CachedAnswer): Promise<void>;
};

// The version in the address changes when the shape of an answer does (v2 added the poster, v3 the
// authors, v4 the Spanish title of a book, v5 the adult setting in the key, v6 the names of a TMDB
// title in both languages, SAG-318), so answers kept in the old shape are not read: a v4 answer
// was asked without adult titles and has no `adult` in its key.
// The cache is keyed by a made-up address on a host that never exists. The query is encoded
// into the address, so two queries cannot collide or add parameters to each other.
function keyFor({ query, type, locale, adult }: CacheKey): Request {
  const params = new URLSearchParams({
    q: query,
    type: type ?? "all",
    locale,
    adult: adult ? "1" : "0",
  });
  return new Request(`https://search-cache.sagashelf.internal/v6?${params}`);
}

/**
 * The search cache on top of the Workers Cache API. It never throws: a cache that does not work
 * (the Cache API may not run on every host) only means every search goes to the providers, and
 * a broken entry is read as a miss. What it keeps is data from TMDB for one day at most, far
 * inside the six months its terms allow (ADR-016).
 */
export function createSearchCache(cache: Cache | null): SearchCache {
  return {
    async get(key) {
      if (!cache) return null;
      try {
        const hit = await cache.match(keyFor(key));
        if (!hit) return null;
        const body = (await hit.json()) as CachedAnswer;
        return Array.isArray(body?.results) ? body : null;
      } catch {
        return null;
      }
    },

    async put(key, answer) {
      if (!cache) return;
      const seconds =
        answer.results.length === 0 ? negativeCacheTtlSeconds : cacheTtlSeconds;
      try {
        await cache.put(
          keyFor(key),
          new Response(JSON.stringify(answer), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${seconds}`,
            },
          }),
        );
      } catch {
        // Not being able to keep an answer costs a later call to the providers, nothing more.
      }
    },
  };
}
