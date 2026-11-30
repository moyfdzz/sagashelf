import type { LocalizedText } from "../db/schema/shared";
import type { Locale } from "../providers/types";
import { normalizeQuery, similarity, withoutOptionalMarks } from "./normalize";

/** The name of a result in the other language of the site, and that language. */
export type OtherTitle = { text: string; lang: Locale };

const otherLocale: Record<Locale, Locale> = { es: "en", en: "es" };

/** Below this a name only looks a little like the query: the default threshold of `pg_trgm`. */
const closeEnough = 0.3;

const compared = (text: string) => withoutOptionalMarks(normalizeQuery(text));

/**
 * How well a name answers the query: 3 when it is the same text, 2 when every word of the query
 * starts a word of the name (what the full-text match finds: "casa pap" finds "La casa de papel"),
 * else its trigram similarity, which is never above 1.
 */
function score(name: string, query: string): number {
  // A missing name answers nothing, even a query that is empty once compared (only marks).
  if (name === "" || query === "") return 0;
  if (name === query) return 3;
  const words = name.split(/\s+/u);
  const starts = query
    .split(/\s+/u)
    .every((part) => words.some((word) => word.startsWith(part)));
  return starts ? 2 : similarity(name, query);
}

/**
 * The name in the other language of the site when that is the one the query matched (SAG-49), so
 * the page can show it in parentheses next to the title: "Inside Out (Intensa-Mente)". Null when
 * the title shown or the original title match at least as well, which is also the case when that
 * name is the same as one of them (the original title is already shown under the title).
 */
export function matchedOtherTitle(
  query: string,
  locale: Locale,
  result: {
    title: string;
    originalTitle: string | null;
    titles: LocalizedText;
  },
): OtherTitle | null {
  const lang = otherLocale[locale];
  const text = result.titles[lang]?.trim() ?? "";
  const wanted = compared(query);
  const best = score(compared(text), wanted);
  return best >= closeEnough &&
    best > score(compared(result.title), wanted) &&
    best > score(compared(result.originalTitle ?? ""), wanted)
    ? { text, lang }
    : null;
}
