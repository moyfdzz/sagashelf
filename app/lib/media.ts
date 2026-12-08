import type { TFunction } from "i18next";

import { formatList } from "./format";

/**
 * The i18next context for the words that say what a person does with a title: books and manga
 * are read, everything else is watched. `undefined` keeps the plain key (the "watched" wording).
 */
export const readingContext = (type: string) =>
  type === "book" || type === "manga" ? "read" : undefined;

/** Where the title is described: the key of its link text, the name to credit, and the page. */
export function mediaSource(provider: string, externalId: string) {
  switch (provider) {
    case "tmdb":
      return {
        name: "tmdb" as const,
        label: "TMDB",
        url: `https://www.themoviedb.org/${externalId}`,
      };
    case "open_library":
      return {
        name: "openLibrary" as const,
        label: "Open Library",
        url: `https://openlibrary.org/works/${externalId}`,
      };
    case "mangadex":
      return {
        name: "mangadex" as const,
        label: "MangaDex",
        url: `https://mangadex.org/title/${externalId}`,
      };
    default:
      return null;
  }
}

/** The most names the sentence of `titleSummary` lists. */
const summaryNames = 3;

/**
 * What a title is in one sentence, from its type, year and creators ("Película de 2021, de Denis
 * Villeneuve."): the description of its page when it has no synopsis in any language, so search
 * engines and shared links still get one (SAG-328). A missing year or creator is left out.
 */
export function titleSummary(
  t: TFunction,
  locale: string,
  title: {
    type: "anime" | "movie" | "series" | "book" | "manga";
    year: number | null;
    creators: readonly string[];
  },
): string {
  const kind = t(`media.kinds.${title.type}`);
  const creators = title.creators.map((name) => name.trim()).filter(Boolean);
  const names = formatList(creators.slice(0, summaryNames), locale);
  const year = title.year ?? undefined;
  if (year && names)
    return t("media.about.yearCreators", { kind, year, names });
  if (year) return t("media.about.year", { kind, year });
  if (names) return t("media.about.creators", { kind, names });
  return t("media.about.kind", { kind });
}
