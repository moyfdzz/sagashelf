import {
  resultsAnswer,
  seasonDetailsAnswer,
  showSeasonsAnswer,
  titleAnswer,
} from "./schemas";
import { createHttpClient, ProviderError, type HttpClient } from "../http";
import { sameName } from "../match-name";
import { airedIn, simplifyTitle, type TmdbShowDates } from "./match";
import type {
  Locale,
  MediaProvider,
  NormalizedMedia,
  SearchOptions,
  TrendingWindow,
} from "../types";
import {
  isItem,
  mapParts,
  mapTitle,
  parseExternalId,
  partNumber,
  tmdbLanguage,
  type TmdbKind,
  type TmdbSeasonDetail,
  type TmdbTitle,
} from "./map";

const baseUrl = "https://api.themoviedb.org/3";

// TMDB allows about 40 requests per second and says the number can change. Stay well under it.
const requestsPerSecond = 30;

// `append_to_response` takes up to 20 extra requests inside one: a series with 40 seasons costs
// 3 calls, not 41 (a Worker on the Free plan may make 50 subrequests per invocation).
const seasonsPerRequest = 20;

type Results = { results?: TmdbTitle[] };

/**
 * TMDB flags `adult` only on hardcore pornography; 18+ erotic films are not flagged and stay. Its
 * API terms forbid an app used with pornographic material (section 1.C, read 2026-11-21), so a
 * flagged title is dropped everywhere, whatever the setting of the person (ADR-058). Searches send
 * `include_adult=false` too; this also covers trending and a title opened by its id.
 */
const notPornography = (raw: TmdbTitle) => raw.adult !== true;

/** Builds a TMDB URL. The token goes in a header, never in the URL. */
function url(path: string, params: Record<string, string>): string {
  return `${baseUrl}${path}?${new URLSearchParams(params)}`;
}

/**
 * TMDB through the `MediaProvider` interface: movies, series and anime (series and movies that
 * TMDB files under Animation and that were made in Japan). Non-commercial use only; the logo and
 * the notice below must be shown on the credits page (SAG-31). Terms read 2026-10-25.
 */
export function createTmdbProvider(http: HttpClient): MediaProvider {
  async function searchKind(
    kind: TmdbKind,
    query: string,
    locale: Locale,
    signal?: AbortSignal,
    /** Only for movies: TMDB keeps the ones released that year, so the first 3 are not the most popular. */
    releasedIn?: number,
  ): Promise<NormalizedMedia[]> {
    const data = await http.getJson<Results>(
      url(`/search/${kind}`, {
        query,
        language: tmdbLanguage[locale],
        include_adult: "false",
        page: "1",
        ...(releasedIn && kind === "movie"
          ? { primary_release_year: String(releasedIn) }
          : {}),
      }),
      { signal, schema: resultsAnswer },
    );
    return (data.results ?? [])
      .filter(notPornography)
      .map((raw) => mapTitle(kind, raw, locale));
  }

  /** Movies and series are asked for together, each with its own endpoint. */
  async function both<T>(ask: (kind: TmdbKind) => Promise<T[]>): Promise<T[]> {
    const answers = await Promise.allSettled([ask("movie"), ask("tv")]);
    const fulfilled = answers.filter((answer) => answer.status === "fulfilled");
    // One of the two failing still leaves the other; both failing is a failure.
    if (fulfilled.length === 0) {
      const failed = answers.find((answer) => answer.status === "rejected");
      throw failed?.reason ?? new ProviderError("tmdb", "network");
    }
    return fulfilled.flatMap((answer) => answer.value);
  }

  const wanted = (item: NormalizedMedia, type: SearchOptions["type"]) =>
    type === undefined || item.type === type;

  return {
    id: "tmdb",
    capabilities: {
      types: ["movie", "series", "anime"],
      parts: true,
      trending: true,
      // `getById` asks for the `translations` (SAG-49, SAG-295).
      bothLanguagesById: true,
    },
    attribution: {
      name: "TMDB",
      url: "https://www.themoviedb.org",
      notice:
        "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    },

    async search(query, { type, locale, signal }) {
      const text = query.trim();
      if (text === "") return [];

      // Anime are inside both endpoints, so anime asks for both and keeps the ones it is.
      const items =
        type === "movie"
          ? await searchKind("movie", text, locale, signal)
          : type === "series"
            ? await searchKind("tv", text, locale, signal)
            : await both((kind) => searchKind(kind, text, locale, signal));
      return items.filter((item) => wanted(item, type));
    },

    async getById(externalId, { locale, signal }) {
      const parsed = parseExternalId(externalId);
      if (!parsed) return null;
      try {
        const raw = await http.getJson<TmdbTitle>(
          url(`/${parsed.kind}/${parsed.id}`, {
            language: tmdbLanguage[locale],
            // The name in the other language comes in the same request (SAG-49).
            append_to_response: "translations",
          }),
          { signal, schema: titleAnswer },
        );
        // Opened by its id, a title TMDB flags adult is "not found" here too.
        return notPornography(raw) ? mapTitle(parsed.kind, raw, locale) : null;
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return null;
        throw error;
      }
    },

    async getParts(externalId, { signal } = {}) {
      const parsed = parseExternalId(externalId);
      // A movie has no parts.
      if (!parsed || parsed.kind !== "tv") return [];

      const show = await http.getJson<{ seasons?: TmdbSeasonDetail[] }>(
        url(`/tv/${parsed.id}`, { language: tmdbLanguage.en }),
        { signal, schema: showSeasonsAnswer },
      );
      // Only the seasons whose number can be stored are asked about, each number once.
      const listed = (show.seasons ?? []).filter(isItem);
      const numbers = [
        ...new Set(
          listed.flatMap((season) => partNumber(season.season_number) ?? []),
        ),
      ];

      const detailed = new Map<number, TmdbSeasonDetail>();
      for (let start = 0; start < numbers.length; start += seasonsPerRequest) {
        const batch = numbers.slice(start, start + seasonsPerRequest);
        const data = await http.getJson<Record<string, TmdbSeasonDetail>>(
          url(`/tv/${parsed.id}`, {
            language: tmdbLanguage.en,
            append_to_response: batch
              .map((number) => `season/${number}`)
              .join(","),
          }),
          { signal, schema: seasonDetailsAnswer },
        );
        for (const number of batch) {
          const season = data[`season/${number}`];
          // The number is the one that was asked for, whatever the detail says of itself.
          if (isItem(season)) {
            detailed.set(number, { ...season, season_number: number });
          }
        }
      }

      // A season TMDB did not detail still counts, without its episodes.
      const seasons = listed.map(
        (season) => detailed.get(season.season_number ?? -1) ?? season,
      );
      return mapParts(seasons);
    },

    async matchByName(request, { locale, signal }) {
      // A book or a manga is looked for in its own catalog (`matchProviderOf`).
      if (request.kind !== "movie" && request.kind !== "tv") return null;
      const { title, kind, year, anime = true } = request;
      const text = title.trim();
      if (text === "") return null;
      // The plain title first; the shorter one only when the first finds nothing that fits, and
      // only for anime, whose names carry season markers and romaji subtitles (SAG-243). A movie or
      // a series of a CSV is named as the person knows it, and its shorter name is often another
      // title (ADR-072).
      const simpler = anime ? simplifyTitle(text) : text;
      for (const query of simpler === text ? [text] : [text, simpler]) {
        // Only anime when an anime is asked for: a name that fits no anime must not land on an
        // unrelated series that happened to air that year. A movie or a series fits any type.
        const found = (await searchKind(kind, query, locale, signal, year))
          .filter((item) => !anime || item.type === "anime")
          .slice(0, 3);
        const checked = await Promise.all(
          found.map(async (item): Promise<string | null> => {
            const id = item.externalId.id;
            // A movie has one date, and the search already sends it.
            if (kind === "movie") return item.year === year ? id : null;
            const numeric = parseExternalId(id)?.id;
            if (numeric === undefined) return null;
            try {
              const show = await http.getJson<TmdbShowDates>(
                url(`/tv/${numeric}`, {}),
                { signal },
              );
              return airedIn(show, year) ? id : null;
            } catch (error) {
              // A series that vanished meanwhile is not a fit; any other failure is a try again.
              if (error instanceof ProviderError && error.status === 404) {
                return null;
              }
              throw error;
            }
          }),
        );
        const fits = found.filter((_, index) => checked[index] !== null);
        // Two titles that fit are a guess, unless exactly one of them has the very name asked for
        // ("Dune" of 2021 and a making-of of that year). Otherwise it is better left for the
        // person than a wrong title.
        const named = fits.filter(
          (item) =>
            sameName(item.title, query) ||
            sameName(item.originalTitle ?? "", query),
        );
        const chosen = fits.length === 1 ? fits : named;
        if (chosen.length === 1 && chosen[0]) return chosen[0].externalId.id;
        if (fits.length > 1) return null;
      }
      return null;
    },

    async trending(window: TrendingWindow, { type, locale, signal }) {
      const path =
        type === "movie"
          ? "movie"
          : type === "series" || type === "anime"
            ? "tv"
            : "all";
      const data = await http.getJson<Results>(
        url(`/trending/${path}/${window}`, {
          language: tmdbLanguage[locale],
        }),
        { signal, schema: resultsAnswer },
      );
      return (data.results ?? [])
        .filter((raw) => raw.media_type !== "person" && notPornography(raw))
        .map((raw) => {
          const kind: TmdbKind =
            path === "all" ? (raw.media_type === "tv" ? "tv" : "movie") : path;
          return mapTitle(kind, raw, locale);
        })
        .filter((item) => wanted(item, type));
    },
  };
}

/** The TMDB provider with its read access token (a Workers secret) and its limits. */
export function createTmdbProviderWithToken(
  token: string,
  overrides: Partial<Parameters<typeof createHttpClient>[0]> = {},
): MediaProvider {
  return createTmdbProvider(
    createHttpClient({
      provider: "tmdb",
      headers: { Authorization: `Bearer ${token}` },
      ratePerSecond: requestsPerSecond,
      // The seasons of a long series come with their episodes in one answer (20 seasons a call).
      maxBodyBytes: 15_000_000,
      ...overrides,
    }),
  );
}
