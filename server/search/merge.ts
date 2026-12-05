import type {
  Locale,
  MediaKind,
  NormalizedMedia,
  ProviderId,
} from "../providers/types";
import { normalizeQuery, similarity, withoutOptionalMarks } from "./normalize";
import type { LocalizedText } from "../db/schema/shared";
import { matchedOtherTitle, type OtherTitle } from "./other-title";

/** One line of the results: a title from our own database or from a provider. */
export type SearchResult = {
  /** Our id, when the title is already in the database. */
  id: string | null;
  provider: ProviderId;
  externalId: string;
  type: MediaKind;
  title: string;
  originalTitle: string | null;
  year: number | null;
  /** The authors, when the source lists them. */
  creators: string[];
  /** The synopsis in the language that was asked for, when there is one. */
  synopsis: string | null;
  /** The provider's address of the poster. The page shows it through the image proxy. */
  imageUrl: string | null;
  popularity: number;
  source: "local" | "provider";
  /**
   * For a title from our database, how the query matched it there, where every saved title is
   * compared. The title shown may be in another language than the one that matched.
   */
  match?: { exact: boolean; similarity: number };
  /**
   * The names of a provider's title in the languages of the site, when the provider sent them
   * (TMDB asks its search in both, SAG-318). Kept in the cache with the answer.
   */
  titles?: LocalizedText;
  /**
   * Its name in the other language of the site when that is the name the query matched (SAG-49):
   * from the names we hold for a title of our database, from `titles` for a provider's (SAG-318).
   * The page shows it in parentheses, and the order counts it as a name of the title.
   */
  otherTitle?: OtherTitle;
};

export function toResult(
  item: NormalizedMedia,
  locale: Locale,
  source: SearchResult["source"],
  id: string | null = null,
): SearchResult {
  return {
    id,
    provider: item.externalId.provider,
    externalId: item.externalId.id,
    type: item.type,
    title: item.title,
    originalTitle: item.originalTitle,
    year: item.year,
    creators: item.creators ?? [],
    // An empty text means the source has none in this language.
    synopsis: item.synopsis[locale] || null,
    imageUrl: item.imageUrl,
    popularity: item.popularity,
    source,
    ...(item.titles ? { titles: item.titles } : {}),
  };
}

/**
 * A provider's title with the name the query matched in the other language, when that is the one
 * (SAG-318). Worked out after the cache, from the query as it was typed, like a title of ours.
 */
export function withOtherTitle(
  result: SearchResult,
  query: string,
  locale: Locale,
): SearchResult {
  if (!result.titles) return result;
  // The names are read here and go no further: the page shows only the one matched.
  const { titles, ...shown } = result;
  if (shown.otherTitle) return shown;
  const otherTitle = matchedOtherTitle(query, locale, {
    title: shown.title,
    originalTitle: shown.originalTitle,
    titles,
  });
  return otherTitle ? { ...shown, otherTitle } : shown;
}

/** The same work under two sources has the same normalized title, year and kind. */
function identity(result: SearchResult): string {
  return `${result.type}|${normalizeQuery(result.title)}|${result.year ?? ""}`;
}

/**
 * Joins the answers of the database and of the providers into one list without repeats. A title
 * is the same when it has the same source id, or the same kind, title and year from another
 * source. The first one wins, and the database goes first, so a title we already hold keeps its id.
 */
export function mergeResults(
  ...lists: readonly (readonly SearchResult[])[]
): SearchResult[] {
  const byId = new Set<string>();
  const byIdentity = new Set<string>();
  const merged: SearchResult[] = [];

  for (const list of lists) {
    for (const result of list) {
      const sourceKey = `${result.provider}:${result.externalId}`;
      const identityKey = identity(result);
      if (byId.has(sourceKey) || byIdentity.has(identityKey)) continue;
      byId.add(sourceKey);
      byIdentity.add(identityKey);
      merged.push(result);
    }
  }
  return merged;
}

// Arabic and Hebrew marks are often left out of a title, so the order reads both spellings as one.
const rankForm = (text: string) => withoutOptionalMarks(normalizeQuery(text));

/**
 * Orders results: an exact title first (its name, its original name or the name in the other
 * language the query matched), then the closest title, then the most popular, and
 * among equals the one that has text in the person's language. The sort is stable, so equal
 * results keep the order the sources gave them.
 */
export function rankResults(
  results: readonly SearchResult[],
  normalizedQuery: string,
): SearchResult[] {
  const query = withoutOptionalMarks(normalizedQuery);
  const scored = results.map((result) => {
    const title = rankForm(result.title);
    const original = rankForm(result.originalTitle ?? "");
    // The name in the other language counts only when it is the one the query matched (SAG-318).
    const other = rankForm(result.otherTitle?.text ?? "");
    return {
      result,
      exact:
        title === query ||
        original === query ||
        (other !== "" && other === query) ||
        result.match?.exact
          ? 1
          : 0,
      close: Math.max(
        similarity(title, query),
        similarity(original, query),
        other === "" ? 0 : similarity(other, query),
        result.match?.similarity ?? 0,
      ),
      // The synopsis is already in the language that was asked for, or missing.
      language: result.synopsis !== null ? 1 : 0,
    };
  });
  return scored
    .sort(
      (a, b) =>
        b.exact - a.exact ||
        b.close - a.close ||
        b.result.popularity - a.result.popularity ||
        b.language - a.language,
    )
    .map((entry) => entry.result);
}
