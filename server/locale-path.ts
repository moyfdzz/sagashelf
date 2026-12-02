import { absoluteUrl } from "./host";
import type { Locale } from "./providers/types";

/**
 * The address of a public page in a language (SAG-311, ADR-075): English at the bare path, Spanish
 * under `/es`. Only for the public pages (a title, a saga, the trending list, the fixed pages); the
 * rule of which paths are public lives in `app/lib/site-paths.ts`, and a test there checks that both
 * agree.
 */
export function inLanguage(path: string, locale: Locale): string {
  if (locale === "en") return path;
  return path === "/" ? "/es" : `/es${path}`;
}

/** The address of a saga in a language. */
export const sagaPath = (slug: string, locale: Locale): string =>
  inLanguage(`/sagas/${slug}`, locale);

/** The absolute address of a public page in each language (SAG-311, ADR-075). */
export type LanguageUrls = Record<Locale, string>;

/**
 * The canonical address of a public page in the language shown, and its address in each language
 * for `hreflang` (SAG-311, ADR-075): each version names itself and every other one, on the apex
 * domain (ADR-074). `pathOf` gives the path of the page in a language.
 */
export function pageAddresses(
  pathOf: (locale: Locale) => string,
  locale: Locale,
): { canonicalUrl: string; languageUrls: LanguageUrls } {
  const languageUrls = {
    en: absoluteUrl(pathOf("en")),
    es: absoluteUrl(pathOf("es")),
  };
  return { canonicalUrl: languageUrls[locale], languageUrls };
}
