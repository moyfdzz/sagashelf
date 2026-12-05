import { airDay, titleYear } from "../../db/storable-dates";
import {
  providerLineOrNull,
  providerTextOrNull,
  repairProviderLine,
} from "../../http/form-text";
import { isServedFile } from "../../images/sources";
import { type Genre, uniqueGenres } from "../genres";
import type { LocalizedText } from "../../db/schema/shared";
import type {
  Locale,
  MediaKind,
  MediaStatus,
  NormalizedMedia,
  NormalizedPart,
} from "../types";

/** The shapes TMDB sends, reduced to the fields that are read. */
export type TmdbTitle = {
  id: number;
  /** TMDB sets it only on hardcore pornography (its contribution bible), never shown here. */
  adult?: boolean;
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  overview?: string;
  poster_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  popularity?: number;
  genre_ids?: number[];
  genres?: { id: number }[];
  origin_country?: string[];
  original_language?: string;
  status?: string;
  media_type?: string;
  /** Minutes of a movie. */
  runtime?: number | null;
  /** Minutes of an episode of a series: TMDB sends a list, often empty. */
  episode_run_time?: number[];
  /**
   * Only on a title opened by its id (`append_to_response=translations`, SAG-49). Nothing checks it
   * before the mapper, so every field is read as unknown.
   */
  translations?: { translations?: unknown };
};

/** One entry of `translations`: a language, a region and the texts in it. */
type TmdbTranslation = {
  iso_639_1?: unknown;
  iso_3166_1?: unknown;
  data?: {
    title?: unknown;
    name?: unknown;
    overview?: unknown;
  } | null;
};

type TmdbSeason = {
  /** Read with `partNumber`: nothing checks it before the mapper. */
  season_number?: number | null;
  name?: string | null;
  air_date?: string | null;
};

type TmdbEpisode = {
  episode_number?: number | null;
  name?: string | null;
  air_date?: string | null;
  runtime?: number | null;
};

export type TmdbSeasonDetail = TmdbSeason & { episodes?: TmdbEpisode[] };

export type TmdbKind = "movie" | "tv";

/** TMDB asks for a language and a region: the Spanish of Mexico, the English of the US. */
export const tmdbLanguage: Record<Locale, string> = {
  es: "es-MX",
  en: "en-US",
};

// w500 is a poster size TMDB serves. The image proxy (SAG-17) picks other sizes from the path.
const imageBase = "https://image.tmdb.org/t/p/w500";

const animationGenre = 16;

/**
 * The genres of TMDB by their number, which is the same in every language, as ours. "Animation" and
 * "TV Movie" are formats, not genres, so they have none; a few of the series ones are two of ours.
 */
const genreOf: Record<number, readonly Genre[]> = {
  28: ["action"],
  12: ["adventure"],
  35: ["comedy"],
  80: ["crime"],
  99: ["documentary"],
  18: ["drama"],
  10751: ["family"],
  14: ["fantasy"],
  36: ["historical"],
  27: ["horror"],
  10402: ["music"],
  9648: ["mystery"],
  10749: ["romance"],
  878: ["sci_fi"],
  53: ["thriller"],
  10752: ["war"],
  37: ["western"],
  10759: ["action", "adventure"],
  10762: ["family"],
  10763: ["news"],
  10764: ["reality"],
  10765: ["sci_fi", "fantasy"],
  10766: ["soap_opera"],
  10767: ["talk_show"],
  10768: ["war"],
};

/** The genres of our list for the numbers TMDB sent. Not called when TMDB sent no list. */
export const genresOf = (ids: readonly number[]): Genre[] =>
  uniqueGenres(ids.flatMap((id) => genreOf[id] ?? []));

/**
 * TMDB has no "anime" type: anime are movies and series with the Animation genre made in
 * Japan. The country is on series, the original language is the signal for movies.
 */
export function classify(kind: TmdbKind, title: TmdbTitle): MediaKind {
  const genres =
    title.genre_ids ?? title.genres?.map((genre) => genre.id) ?? [];
  const japanese =
    title.origin_country?.includes("JP") || title.original_language === "ja";
  if (genres.includes(animationGenre) && japanese) return "anime";
  return kind === "movie" ? "movie" : "series";
}

/** The id in our table. Movies and series have separate id spaces in TMDB, so the kind is kept. */
export function toExternalId(kind: TmdbKind, id: number): string {
  return `${kind}/${id}`;
}

export function parseExternalId(
  externalId: string,
): { kind: TmdbKind; id: number } | null {
  const match = /^(movie|tv)\/(\d{1,9})$/.exec(externalId);
  return match ? { kind: match[1] as TmdbKind, id: Number(match[2]) } : null;
}

const yearOf = (date: string | undefined): number | null =>
  titleYear(Number(date?.slice(0, 4)));

function statusOf(status: string | undefined): MediaStatus {
  switch (status) {
    case "Returning Series":
      return "ongoing";
    case "Ended":
    case "Released":
      return "finished";
    case "Canceled":
      return "cancelled";
    case "Planned":
    case "In Production":
    case "Post Production":
    case "Rumored":
      return "upcoming";
    default:
      return "unknown";
  }
}

/**
 * The longest length that is believed, about 69 days: above the longest experimental films, and far
 * under what the `int` of Postgres takes, which the average of the episodes is written as (SAG-284).
 */
const longestMinutes = 100_000;

/** A length in minutes that makes sense; TMDB sends 0 or null for the ones it does not know. */
const minutesOrUndefined = (value: number | null | undefined) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value > 0 &&
  value <= longestMinutes
    ? value
    : undefined;

/**
 * Whether an item of a list of the answer is an object. The schemas check the lists and not their
 * items, so a null among the seasons or the episodes is left out and does not stop the others.
 */
export const isItem = (value: unknown): boolean =>
  typeof value === "object" && value !== null;

/** The largest number the `int` column of a part takes. */
const largestPartNumber = 2_147_483_647;

/**
 * The number of a season or an episode as the table takes it, a whole number from 0 (the specials
 * are season 0), or null. One number the table refuses would stop every part of the series, which
 * are written by one statement (SAG-284).
 */
export const partNumber = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= largestPartNumber
    ? value
    : null;

/** The length of an episode of a series, from the list TMDB sends: their average. */
function episodeMinutes(list: number[] | undefined): number | undefined {
  const known = (Array.isArray(list) ? list : []).filter((v) =>
    minutesOrUndefined(v),
  );
  return known.length
    ? Math.round(known.reduce((sum, v) => sum + v, 0) / known.length)
    : undefined;
}

export const otherLocale: Record<Locale, Locale> = { es: "en", en: "es" };

/**
 * The entry of `translations` for a language and region (`es-MX`), or undefined when TMDB sent no
 * translations (a search), sent ones it cannot read, or has none there.
 */
function translation(raw: TmdbTitle, tag: string): TmdbTranslation | undefined {
  const list = raw.translations?.translations;
  if (!Array.isArray(list)) return undefined;
  const [language, region] = tag.split("-");
  return (list as TmdbTranslation[]).find(
    (item) =>
      isItem(item) && item.iso_639_1 === language && item.iso_3166_1 === region,
  );
}

/** The texts of an entry of `translations`, or undefined when they are not an object. */
const dataOf = (entry: TmdbTranslation | undefined) =>
  entry && isItem(entry.data) ? (entry.data ?? undefined) : undefined;

/** The synopsis of an entry of `translations`, cleaned as a synopsis, or null when it has none. */
function overviewOf(entry: TmdbTranslation | undefined): string | null {
  const overview = dataOf(entry)?.overview;
  return typeof overview === "string" ? providerTextOrNull(overview) : null;
}

/**
 * The entries a synopsis in a language of the site is read from, in order: the Spanish of Mexico,
 * then the one of Spain, which TMDB often holds alone (SAG-295); the English of the US. Unlike a
 * name, the words of a synopsis do not change between those regions.
 */
const synopsisTags: Record<Locale, readonly string[]> = {
  es: [tmdbLanguage.es, "es-ES"],
  en: [tmdbLanguage.en],
};

/**
 * The synopsis in both languages of the site (SAG-295). A title opened by its id brings, in the
 * same request, the synopsis of every language in `translations` (SAG-49): the same text TMDB
 * answers when asked in that language, the entry of the original language included, and an entry
 * with no synopsis only where TMDB's own answer has none either (97 titles, 2026-12-01). The language asked takes TMDB's own answer, then the
 * translations.
 *
 * `noSynopsisIn` lists each language where TMDB sent an empty synopsis: the one asked, or an entry
 * of the other with no text. It is saved as "asked, nothing there", over a text we hold (SAG-308).
 * With no entry at all the other language is left out, as "not asked": the first visit in that
 * language asks TMDB, as before.
 */
function synopsisOf(
  raw: TmdbTitle,
  locale: Locale,
): { synopsis: LocalizedText; noSynopsisIn?: Locale[] } {
  const synopsis: LocalizedText = {};
  const own =
    providerTextOrNull(raw.overview) ??
    synopsisTags[locale]
      .map((tag) => overviewOf(translation(raw, tag)))
      .find((text) => text !== null);
  if (own) synopsis[locale] = own;
  // A language counts as "TMDB has none" only when TMDB sent a synopsis field there, empty: an
  // answer that left it out says nothing, and must not empty the text we hold (SAG-308).
  const noSynopsisIn: Locale[] =
    !own && typeof raw.overview === "string" ? [locale] : [];

  const other = otherLocale[locale];
  const entries = synopsisTags[other].map((tag) => translation(raw, tag));
  const text = entries.map(overviewOf).find((found) => found !== null);
  if (text) synopsis[other] = text;
  else if (
    entries.some((entry) => typeof dataOf(entry)?.overview === "string")
  ) {
    noSynopsisIn.push(other);
  }
  return noSynopsisIn.length ? { synopsis, noSynopsisIn } : { synopsis };
}

/**
 * Whether a reader of the site can read a name: it has a Latin letter, or neither a letter nor a
 * digit other than 0 to 9 (a number, such as "1987"). A name only in another script ("گبه",
 * "君の名は。", "١٩٨٧") is what TMDB answers when it has no name in the language asked, and a
 * reader of Spanish or English cannot read it (SAG-325). A title opened by its id and a search
 * (asked in both languages, SAG-318) carry the name of the other language; a trending list does
 * not, so it still shows the original.
 */
const readable = (name: string): boolean =>
  /\p{Script=Latin}/u.test(name) || !/\p{L}|(?![0-9])\p{Nd}/u.test(name);

/**
 * The title in the other language of the site, from the translations TMDB sends with a title
 * opened by its id (SAG-49), so a title is found by its name in both languages as soon as it is
 * saved. Only the language and region the site asks for count (`es-MX`, `en-US`): the Spanish of
 * Spain names films otherwise ("Del revés (Inside Out)"). TMDB leaves the name empty when it is the
 * original title, and so does its answer in that language, so the original title is used then,
 * unless the reader cannot read it and can read the name of the language asked (SAG-325). A search
 * sends no translations: there the name comes from the same search asked in the other language
 * (`otherAnswer`, SAG-318), where TMDB already put the original title in place of a missing name.
 * Nothing when TMDB sent neither or has no name in that language.
 */
function otherTitles(
  kind: TmdbKind,
  raw: TmdbTitle,
  locale: Locale,
  original: string | null,
  own: string,
  otherAnswer?: TmdbTitle,
): Partial<Record<Locale, string>> | undefined {
  const other = otherLocale[locale];
  const entry = translation(raw, tmdbLanguage[other]);
  if (!entry && !otherAnswer) return undefined;
  // An entry with no data means the name is the original title, as TMDB's own answer does.
  const data = entry ? dataOf(entry) : otherAnswer;
  const said = kind === "movie" ? data?.title : data?.name;
  // A search answers an original the reader cannot read where TMDB has no name; the translations
  // leave it empty. Both mean "no name", so both give way to a readable name of the language asked.
  const name =
    !entry && typeof said === "string" && said === original && !readable(said)
      ? null
      : said;
  // With no name there, an original the reader cannot read gives way to the readable name of the
  // language asked (SAG-325).
  const fallback =
    original && !readable(original) && own && readable(own) ? own : original;
  const title =
    (typeof name === "string" ? providerLineOrNull(name) : null) ?? fallback;
  return title ? { [other]: title } : undefined;
}

/** The address of a poster path (`/name.jpg`), or null when the image proxy would not serve it. */
function posterAddress(path: unknown): string | null {
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  return isServedFile("tmdb", path.slice(1)) ? `${imageBase}${path}` : null;
}

/**
 * One TMDB movie or series as a title of ours, in the language that was asked for. `otherAnswer` is
 * the same title in TMDB's answer to the same search in the other language (SAG-318).
 */
export function mapTitle(
  kind: TmdbKind,
  raw: TmdbTitle,
  locale: Locale,
  otherAnswer?: TmdbTitle,
): NormalizedMedia {
  const ownName = kind === "movie" ? raw.title : raw.name;
  const originalName =
    kind === "movie" ? raw.original_title : raw.original_name;
  const original = providerLineOrNull(originalName);
  // A few films are named with a character that is not drawn: with nothing else to show, that name
  // stays. A name made only of what a save refuses leaves the title empty, which `saveMedia` never
  // writes over a name it holds (SAG-285).
  const asked =
    providerLineOrNull(ownName) ??
    original ??
    (repairProviderLine(ownName ?? "") ||
      repairProviderLine(originalName ?? ""));
  const runtimeMinutes =
    kind === "movie"
      ? minutesOrUndefined(raw.runtime)
      : episodeMinutes(raw.episode_run_time);
  // A search brings the numbers (`genre_ids`) and a title its list of genres; with neither, TMDB
  // did not say, which is not the same as "none".
  const genreIds = raw.genre_ids ?? raw.genres?.map((genre) => genre.id);
  const titles = otherTitles(kind, raw, locale, original, asked, otherAnswer);
  // TMDB answers the original name when it has none in the language asked. One the reader cannot
  // read gives way to the readable name of the other language, which also gives the address a real
  // slug; the original stays as the original title (SAG-325). An empty name counts as readable and
  // stays empty, so it never replaces a name we hold (SAG-285).
  const otherName = titles?.[otherLocale[locale]];
  const title =
    !readable(asked) && otherName && readable(otherName) ? otherName : asked;
  const { synopsis, noSynopsisIn } = synopsisOf(raw, locale);

  return {
    type: classify(kind, raw),
    title,
    ...(titles ? { titles } : {}),
    originalTitle: original && original !== title ? original : null,
    year: yearOf(kind === "movie" ? raw.release_date : raw.first_air_date),
    synopsis,
    ...(noSynopsisIn ? { noSynopsisIn } : {}),
    imageUrl: posterAddress(raw.poster_path),
    status: statusOf(raw.status),
    popularity: raw.popularity ?? 0,
    ...(runtimeMinutes ? { runtimeMinutes } : {}),
    ...(genreIds ? { genres: genresOf(genreIds) } : {}),
    externalId: { provider: "tmdb", id: toExternalId(kind, raw.id) },
  };
}

/**
 * The seasons of a series, and the episodes of each one. All of them are written by one statement,
 * so a name loses what Postgres refuses, such as half an emoji (SAG-282), and keeps what its
 * script is written with, like the name of a title (SAG-287). For the same reason a part whose
 * number the table refuses is left out, and a number said twice keeps its first part: the statement
 * cannot write one row twice. A season that is left out takes its episodes with it, or they would
 * land under the season that kept the number (SAG-284).
 */
export function mapParts(seasons: TmdbSeasonDetail[]): NormalizedPart[] {
  const seasonsSeen = new Set<number>();
  return seasons.filter(isItem).flatMap((season) => {
    const seasonNumber = partNumber(season.season_number);
    if (seasonNumber === null || seasonsSeen.has(seasonNumber)) return [];
    seasonsSeen.add(seasonNumber);

    const episodesSeen = new Set<number>();
    const episodes = Array.isArray(season.episodes)
      ? season.episodes.filter(isItem)
      : [];
    return [
      {
        kind: "season" as const,
        number: seasonNumber,
        title: providerLineOrNull(season.name),
        airDate: airDay(season.air_date),
      },
      ...episodes.flatMap((episode) => {
        const number = partNumber(episode.episode_number);
        if (number === null || episodesSeen.has(number)) return [];
        episodesSeen.add(number);
        const runtimeMinutes = minutesOrUndefined(episode.runtime);
        return [
          {
            kind: "episode" as const,
            number,
            title: providerLineOrNull(episode.name),
            airDate: airDay(episode.air_date),
            seasonNumber,
            ...(runtimeMinutes ? { runtimeMinutes } : {}),
          },
        ];
      }),
    ];
  });
}
