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
