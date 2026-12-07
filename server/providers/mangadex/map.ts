import { titleYear } from "../../db/storable-dates";
import { providerLineOrNull, providerTextOrNull } from "../../http/form-text";
import { isServedFile } from "../../images/sources";
import { type Genre, uniqueGenres } from "../genres";
import type { Locale, MediaStatus, NormalizedMedia } from "../types";

type LangMap = Record<string, string>;

/** One related record of a manga, with the fields we ask for through `includes[]`. */
type MangadexRelationship = {
  id: string;
  type: string;
  attributes?: { name?: string; fileName?: string };
};

/** A manga as MangaDex sends it, reduced to the fields that are read. */
export type MangadexManga = {
  id: string;
  type?: string;
  attributes?: {
    title?: LangMap;
    altTitles?: LangMap[];
    description?: LangMap;
    originalLanguage?: string;
    status?: string;
    year?: number | null;
    contentRating?: string;
    tags?: MangadexTag[];
    /**
     * Ids in other catalogs: `al` is AniList, `mal` is MyAnimeList (read 2026-10-30), `mu` is
     * MangaUpdates, in base 36 (read 2026-12-07).
     */
    links?: { al?: string; mal?: string; mu?: string } | null;
  };
  relationships?: MangadexRelationship[];
};

/** A tag as MangaDex sends it with a manga: `group` is genre, theme, format or content. */
export type MangadexTag = {
  attributes?: { name?: LangMap; group?: string };
};

/**
 * The tags of MangaDex (read 2026-10-30 from `GET /manga/tag`) that match a genre of ours, by their
 * English name. The tags of the groups `format` and `content` are never read, and a tag with no
 * match is dropped, so none of MangaDex's own tags is stored.
 */
const genreOfTag: Record<string, readonly Genre[]> = {
  action: ["action"],
  adventure: ["adventure"],
  "boys' love": ["boys_love"],
  comedy: ["comedy"],
  cooking: ["cooking"],
  crime: ["crime"],
  demons: ["supernatural"],
  drama: ["drama"],
  fantasy: ["fantasy"],
  ghosts: ["supernatural"],
  "girls' love": ["girls_love"],
  harem: ["harem"],
  historical: ["historical"],
  horror: ["horror"],
  isekai: ["isekai"],
  mafia: ["crime"],
  "magical girls": ["magical_girl"],
  "martial arts": ["martial_arts"],
  mecha: ["mecha"],
  medical: ["medical"],
  military: ["military"],
  music: ["music"],
  mystery: ["mystery"],
  philosophical: ["philosophical"],
  police: ["crime"],
  "post-apocalyptic": ["post_apocalyptic"],
  psychological: ["psychological"],
  reincarnation: ["reincarnation"],
  romance: ["romance"],
  samurai: ["samurai"],
  "school life": ["school_life"],
  "sci-fi": ["sci_fi"],
  "slice of life": ["slice_of_life"],
  sports: ["sports"],
  superhero: ["superhero"],
  supernatural: ["supernatural"],
  survival: ["survival"],
  thriller: ["thriller"],
  "time travel": ["time_travel"],
  tragedy: ["tragedy"],
  vampires: ["vampire"],
  "video games": ["video_games"],
  wuxia: ["wuxia"],
  zombies: ["zombie"],
};

const readGroups = new Set(["genre", "theme"]);

const numericId = /^[0-9]{1,9}$/;

/**
 * A series of MangaUpdates is named on its site by its id in base 36, seven characters (`njeqwry`
 * is 51239621230, the id its API takes; its staff said so, and 299 of the 300 manga MangaDex follows
 * most had one, read 2026-12-07). The old ids of up to six digits are another numbering, and are
 * left out.
 */
const mangaupdatesSlug = /^[0-9a-z]{7}$/;

/**
 * The ids of a manga in other catalogs: AniList and MyAnimeList are the bridge to Wikidata
 * (SAG-16), and MangaUpdates gives its number of volumes (SAG-327), kept as the decimal id its API
 * takes.
 */
export function crossIdsOfLinks(
  links: NonNullable<MangadexManga["attributes"]>["links"],
): { mal?: string; anilist?: string; mangaupdates?: string } {
  const mal = links?.mal?.trim();
  const anilist = links?.al?.trim();
  const mu = links?.mu?.trim().toLowerCase();
  return {
    ...(mal && numericId.test(mal) ? { mal } : {}),
    ...(anilist && numericId.test(anilist) ? { anilist } : {}),
    ...(mu && mangaupdatesSlug.test(mu)
      ? { mangaupdates: String(parseInt(mu, 36)) }
      : {}),
  };
}

/** The genres of our list for the tags of a manga. */
export function genresOfTags(tags: readonly MangadexTag[]): Genre[] {
  return uniqueGenres(
    tags.flatMap((tag) => {
      const group = tag.attributes?.group;
      const name = tag.attributes?.name?.en?.trim().toLowerCase();
      return group && readGroups.has(group) && name
        ? (genreOfTag[name] ?? [])
        : [];
    }),
  );
}

const coverBase = "https://uploads.mangadex.org/covers";

/**
 * The ratings asked for everybody. `erotica` is asked for only when the person who searches turned
 * adult material on (SAG-70, ADR-058), and a title with it is saved as adult. `pornographic` is
 * never asked for and never mapped, so a title opened by its id does not get around it either:
 * pornography does not come into SagaShelf from any source (ADR-058).
 */
export const allowedRatings = ["safe", "suggestive"] as const;
export const adultRatings = ["erotica"] as const;
const shownRatings: readonly string[] = [...allowedRatings, ...adultRatings];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id of a manga in lowercase, or null when it is not one. */
export function parseExternalId(value: string): string | null {
  const id = value.trim().toLowerCase();
  return uuid.test(id) ? id : null;
}

/** The language codes MangaDex uses for the two languages of the app. */
const languages: Record<Locale, readonly string[]> = {
  es: ["es", "es-la"],
  en: ["en"],
};

/** The first of these texts that shows something, or null. */
function firstLine(texts: readonly (string | undefined)[]): string | null {
  for (const text of texts) {
    const line = providerLineOrNull(text);
    if (line) return line;
  }
  return null;
}

/**
 * The title in the language of the visitor when the title or one of the alternative titles has it,
 * then in English, then the title MangaDex lists (mostly the romaji), then any alternative.
 */
function chooseTitle(
  attributes: NonNullable<MangadexManga["attributes"]>,
  locale: Locale,
): string | null {
  const main = attributes.title ?? {};
  const alts = attributes.altTitles ?? [];
  const inLanguage = (codes: readonly string[]) =>
    firstLine(codes.flatMap((code) => [main, ...alts].map((map) => map[code])));
  return (
    inLanguage(languages[locale]) ??
    inLanguage(languages.en) ??
    firstLine([main, ...alts].flatMap((map) => Object.values(map)))
  );
}

/**
 * A description as plain text. MangaDex writes Markdown and often adds a line of rule (`---` or
 * `___`) followed by credits and links, which we do not show.
 */
export function plainDescription(raw: string | undefined): string | null {
  if (!raw) return null;
  const first =
    raw.split(/(?:^|\n)\s*(?:-{3,}|_{3,}|\*{3,})\s*(?:\n|$)/)[0] ?? "";
  return providerTextOrNull(
    first
      .replace(/\r\n?/g, "\n")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/\n{3,}/g, "\n\n"),
  );
}

function statusOf(status: string | undefined): MediaStatus {
  switch (status) {
    case "ongoing":
      return "ongoing";
    case "completed":
      return "finished";
    case "cancelled":
      return "cancelled";
    // A series on hiatus is neither being published nor over.
    default:
      return "unknown";
  }
}

/**
 * One manga as a title of ours, or null when it is not a manga we may show. The text of a
 * description is in the languages MangaDex has it in, so both of ours are filled at once and a
 * second call for the other language is not needed. The title of the other language is the one a
 * visitor in that language would get, so a manga is found by both names once saved (SAG-49).
 */
export function mapManga(
  raw: MangadexManga,
  locale: Locale,
): NormalizedMedia | null {
  const id = parseExternalId(raw.id ?? "");
  const attributes = raw.attributes;
  if (!id || !attributes) return null;
  const rating = attributes.contentRating ?? "safe";
  if (!shownRatings.includes(rating)) return null;
  const title = chooseTitle(attributes, locale);
  if (!title) return null;
  const otherLocale: Locale = locale === "es" ? "en" : "es";
  const otherTitle = chooseTitle(attributes, otherLocale);

  const original = firstLine([
    ...Object.values(attributes.title ?? {}),
    ...(attributes.altTitles ?? []).map(
      (alt) => alt[attributes.originalLanguage ?? ""],
    ),
  ]);

  const description = attributes.description ?? {};
  const es = plainDescription(description.es ?? description["es-la"]);
  const en = plainDescription(description.en);

  const creators = [
    ...new Set(
      (raw.relationships ?? [])
        .filter((rel) => rel.type === "author" || rel.type === "artist")
        .map((rel) => providerLineOrNull(rel.attributes?.name))
        .filter((name): name is string => name !== null),
    ),
  ];
  // A file name is part of an address, not a text to clean: it is kept as it is, or not at all.
  const cover = raw.relationships
    ?.find((rel) => rel.type === "cover_art")
    ?.attributes?.fileName?.trim();
  const imageUrl =
    cover && isServedFile("mangadex", `${id}_${cover}`)
      ? `${coverBase}/${id}/${cover}`
      : null;

  return {
    type: "manga",
    title,
    ...(otherTitle ? { titles: { [otherLocale]: otherTitle } } : {}),
    originalTitle: original && original !== title ? original : null,
    year: titleYear(attributes.year),
    synopsis: { ...(es ? { es } : {}), ...(en ? { en } : {}) },
    ...(creators.length > 0 ? { creators } : {}),
    // MangaDex always sends the tags of a manga: a manga with none of ours is "asked, none".
    genres: genresOfTags(attributes.tags ?? []),
    crossIds: crossIdsOfLinks(attributes.links),
    imageUrl,
    status: statusOf(attributes.status),
    // MangaDex sends no popularity with a search; the order is its relevance, which is kept.
    popularity: 0,
    // MangaDex always rates a manga, so a title that stops being adult is saved as not adult.
    adult: (adultRatings as readonly string[]).includes(rating),
    externalId: { provider: "mangadex", id },
  };
}
