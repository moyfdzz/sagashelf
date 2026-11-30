import { createHttpClient, ProviderError, type HttpClient } from "../http";
import { isRemoved } from "../removed";
import type { MediaProvider, NormalizedMedia } from "../types";
import {
  adultRatings,
  allowedRatings,
  mapManga,
  parseExternalId,
  type MangadexManga,
} from "./map";
import { pickManga } from "./match";

const baseUrl = "https://api.mangadex.org";

// MangaDex allows about 5 requests per second per address and bans one that keeps asking after a
// 429 (terms read 2026-10-28). Stay under it; a Worker shares its address with others.
const requestsPerSecond = 4;
const pageSize = 20;
// The manga a lookup by name reads (SAG-297). The search keeps only the year asked for, so the one
// meant is among the first few; measured on 40 names typed as a person would.
const matchSize = 10;

type Collection = { data?: MangadexManga[] };
type Single = { data?: MangadexManga };

function params(extra: Record<string, string> = {}): URLSearchParams {
  const query = new URLSearchParams(extra);
  // The authors and the cover come in the same answer, so a title costs one call.
  for (const kind of ["cover_art", "author", "artist"]) {
    query.append("includes[]", kind);
  }
  return query;
}

/**
 * MangaDex through the `MediaProvider` interface: manga series, metadata only. It never asks for
 * chapters. The terms (read 2026-10-28) require crediting MangaDex, forbid ads and paid services,
 * ask for a real `User-Agent` and no `Via` header, and say that its images must go through our own
 * proxy (a hotlinked image gets a different one). `removed` is the list of titles that must not be
 * shown (ADR-022).
 */
export function createMangadexProvider(
  http: HttpClient,
  removed?: ReadonlySet<string>,
): MediaProvider {
  const shown = (item: NormalizedMedia | null): item is NormalizedMedia =>
    item !== null && !isRemoved("mangadex", item.externalId.id, removed);

  return {
    id: "mangadex",
    capabilities: {
      types: ["manga"],
      parts: false,
      trending: false,
      adultRatings: true,
    },
    attribution: {
      name: "MangaDex",
      url: "https://mangadex.org",
      notice:
        "Manga data from MangaDex. Metadata only: chapters are not shown.",
    },

    async search(query, { type, locale, signal, includeAdult }) {
      const text = query.trim();
      if (text === "" || (type !== undefined && type !== "manga")) return [];

      const search = params({ title: text, limit: String(pageSize) });
      search.append("order[relevance]", "desc");
      const ratings = includeAdult
        ? [...allowedRatings, ...adultRatings]
        : allowedRatings;
      for (const rating of ratings) {
        search.append("contentRating[]", rating);
      }
      const data = await http.getJson<Collection>(
        `${baseUrl}/manga?${search}`,
        { signal },
      );
      return (
        (data.data ?? [])
          .map((raw) => mapManga(raw, locale))
          .filter(shown)
          // A rating that was not asked for and came anyway is dropped too.
          .filter((item) => includeAdult || !item.adult)
      );
    },

    async matchByName(request, { signal }) {
      if (request.kind !== "manga") return null;
      const text = request.title.trim();
      if (text === "") return null;
      // No includes: a lookup reads only the names and the year, and saving the manga asks again.
      const search = new URLSearchParams({
        title: text,
        year: String(request.year),
        limit: String(matchSize),
      });
      search.append("order[relevance]", "desc");
      // Never adult material, whatever the person turned on: a wrong guess there costs too much,
      // and the local match and TMDB leave it out too (SAG-297).
      for (const rating of allowedRatings) {
        search.append("contentRating[]", rating);
      }
      const data = await http.getJson<Collection>(
        `${baseUrl}/manga?${search}`,
        { signal },
      );
      // A rating that was not asked for and came anyway is dropped, as in the search.
      const listed = (data.data ?? []).filter(
        (raw) =>
          !isRemoved("mangadex", raw.id, removed) &&
          (allowedRatings as readonly string[]).includes(
            raw.attributes?.contentRating ?? "safe",
          ),
      );
      return pickManga(listed, { title: text, year: request.year });
    },

    async getById(externalId, { locale, signal }) {
      const id = parseExternalId(externalId);
      if (!id || isRemoved("mangadex", id, removed)) return null;
      try {
        const data = await http.getJson<Single>(
          `${baseUrl}/manga/${id}?${params()}`,
          { signal },
        );
        const item = data.data ? mapManga(data.data, locale) : null;
        return shown(item) ? item : null;
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return null;
        throw error;
      }
    },

    // Chapters are never read: the terms of the scanlation groups apply to them, not to metadata.
    async getParts() {
      return [];
    },
  };
}

/** The MangaDex provider with its rate and the statuses that must stop it. No key is needed. */
export function createMangadexProviderWithDefaults(
  overrides: Partial<Parameters<typeof createHttpClient>[0]> = {},
  removed?: ReadonlySet<string>,
): MediaProvider {
  return createMangadexProvider(
    createHttpClient({
      provider: "mangadex",
      ratePerSecond: requestsPerSecond,
      // A 429 or a 403 means the address is being limited or banned: no retry, circuit open.
      stopOnStatus: [429, 403],
      stopMs: 60_000,
      ...overrides,
    }),
    removed,
  );
}
