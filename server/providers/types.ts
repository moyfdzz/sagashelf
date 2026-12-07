import type { LocalizedText } from "../db/schema/shared";
import type { Genre } from "./genres";

/** The kinds of title a provider can return. `custom` titles are made by people, not fetched. */
export type MediaKind = "anime" | "movie" | "series" | "book" | "manga";

export type Locale = "es" | "en";

export type MediaStatus =
  "upcoming" | "ongoing" | "finished" | "cancelled" | "unknown";

/** Where an external id comes from. The same names as the `external_provider` column. */
export type ProviderId =
  | "tmdb"
  | "tvmaze"
  | "wikidata"
  | "open_library"
  | "google_books"
  | "mangadex"
  | "mangaupdates";

/** One title in the shape the app uses, whichever source it came from. */
export type NormalizedMedia = {
  type: MediaKind;
  /** In the language that was asked for, when the source has it. */
  title: string;
  /**
   * The title in other languages, when the source gives one title and knows what it is in another
   * language. `title` is saved for the language that was asked for, and these are added to it.
   */
  titles?: LocalizedText;
  originalTitle: string | null;
  year: number | null;
  /**
   * Usually only the language that was asked for is filled. A source that has one text in a single
   * language (Open Library) fills that language whatever was asked; one that sends every language
   * in one answer (MangaDex, TMDB by its id since SAG-295) fills both.
   */
  synopsis: LocalizedText;
  /**
   * Languages other than the one asked for in which the source said it has no synopsis, saved as
   * "asked, nothing there" (an empty text). For TMDB it replaces a synopsis we hold, since TMDB says
   * it has none (SAG-308); for another source it never does. Left out, a language missing from
   * `synopsis` stays "not asked yet" (SAG-295).
   */
  noSynopsisIn?: Locale[];
  /** Authors, in the order the source lists them. Left out when the source has none. */
  creators?: string[];
  /**
   * Minutes of a movie, or of a typical episode of a series. Left out when the source does not say.
   * For a series that gives the length per episode, `saveParts` replaces it with their average.
   */
  runtimeMinutes?: number;
  /**
   * The genres of our own list (ADR-024). Left out when the source did not say; an empty list
   * says "asked, and none of ours fits", which a refresh does not ask again.
   */
  genres?: Genre[];
  /**
   * Ids the source gives for the same title in other catalogs (SAG-16). Left out when the source
   * does not carry that field; an empty object says "asked, none given".
   */
  crossIds?: { mal?: string; anilist?: string; mangaupdates?: string };
  imageUrl: string | null;
  status: MediaStatus;
  popularity: number;
  /**
   * True when the source rates the title as adult material we may show to a person who turned it
   * on (SAG-70, ADR-058). Left out when the source has no such rating, which keeps what we hold.
   */
  adult?: boolean;
  /** The id in the source. One (provider, id) pair belongs to one title. */
  externalId: { provider: ProviderId; id: string };
};

/** A season or an episode of a series, a volume or a chapter of a book. */
export type NormalizedPart = {
  kind: "season" | "episode" | "volume" | "chapter";
  number: number;
  title: string | null;
  /** `YYYY-MM-DD`. */
  airDate: string | null;
  /** For an episode, its length in minutes when the source says it. */
  runtimeMinutes?: number;
  /** For an episode, the number of its season. */
  seasonNumber?: number;
};

export type Attribution = {
  name: string;
  url: string;
  /** The wording the source requires, in English. */
  notice: string;
};

export type SearchOptions = {
  /** Without a type, every kind the provider covers. */
  type?: MediaKind;
  locale: Locale;
  signal?: AbortSignal;
  /**
   * Whether the person who searches turned on adult material (SAG-70). A provider that can rate
   * its titles asks for the adult ones only then; the others ignore it.
   */
  includeAdult?: boolean;
};

/** The most requests `matchByName` may make on TMDB: two searches and three shows to read. */
export const matchCallsMax = 8;

/**
 * The most requests `matchByName` may make for a book (one search, and a second when Open Library
 * refuses the first, as it does for a name like "It") and for a manga (one search). With the 3 or
 * 1 of saving the title, each fits in one place of the import queue (SAG-297).
 */
export const bookMatchCallsMax = 2;
export const mangaMatchCallsMax = 1;

/**
 * A title of another tracker with no id of ours, as it is looked for by name (ADR-072): a movie or
 * a series on TMDB by its year, a book on Open Library by its author or its year (editions make the
 * year weak, so a book needs one of them), and a manga on MangaDex by its year (SAG-297).
 */
export type MatchRequest =
  | {
      kind: "movie" | "tv";
      title: string;
      year: number;
      /** Only anime fit (the default, SAG-243); false lets a movie or a series of any type fit (ADR-072). */
      anime?: boolean;
    }
  | {
      kind: "book";
      title: string;
      year: number | null;
      author: string | null;
    }
  | { kind: "manga"; title: string; year: number };

/** The provider that looks for each kind of `MatchRequest`, and whose id the title then gets. */
export const matchProviderOf = {
  movie: "tmdb",
  tv: "tmdb",
  book: "open_library",
  manga: "mangadex",
} as const satisfies Record<MatchRequest["kind"], ProviderId>;

export type TrendingWindow = "day" | "week";

/** What every data source implements, so one can be added, removed or replaced alone. */
export interface MediaProvider {
  readonly id: ProviderId;
  readonly capabilities: {
    types: readonly MediaKind[];
    parts: boolean;
    trending: boolean;
    /**
     * True when the provider rates its titles and answers `includeAdult` with more of them (SAG-70).
     * Only then does the search cache keep two answers for one query.
     */
    adultRatings?: boolean;
    /**
     * True when one answer of `getById` also carries the name and the synopsis of the other
     * language of the site (TMDB's `translations`, SAG-295). The refresh then asks once per title
     * and asks the other language only when the answer lacks it (SAG-307). A title it does not know
     * (null) is unknown in every language, so the other is not asked then either (SAG-309).
     */
    bothLanguagesById?: boolean;
  };
  readonly attribution: Attribution;

  search(query: string, options: SearchOptions): Promise<NormalizedMedia[]>;
  getById(
    externalId: string,
    options: { locale: Locale; signal?: AbortSignal },
  ): Promise<NormalizedMedia | null>;
  getParts(
    externalId: string,
    options?: { signal?: AbortSignal },
  ): Promise<NormalizedPart[]>;
  /**
   * Finds the one title a tracker without our ids means by its name (SAG-243, ADR-072): the
   * external id, or null when none fits or more than one does. A provider answers only the kinds
   * `matchProviderOf` gives it, and null for the others. It makes at most `matchCallsMax` requests
   * (`bookMatchCallsMax` and `mangaMatchCallsMax` for a book and a manga).
   */
  matchByName?(
    request: MatchRequest,
    options: { locale: Locale; signal?: AbortSignal },
  ): Promise<string | null>;
  /**
   * The work each ISBN (13 digits) belongs to, in one request (SAG-67): a book that only Google
   * Books found opens the page of the same book here. An ISBN of no work, or of more than one, is
   * left out of the map.
   */
  worksByIsbn?(
    isbns: readonly string[],
    options: { signal?: AbortSignal },
  ): Promise<Map<string, string>>;
  trending?(
    window: TrendingWindow,
    options: SearchOptions,
  ): Promise<NormalizedMedia[]>;
}
