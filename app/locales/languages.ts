// The languages and their names, without their text: the browser imports this, and the text of
// each language is a chunk of its own that `load.ts` fetches (SAG-306).

/** Spanish is the default; English is selectable. */
export const supportedLanguages = ["es", "en"] as const;
export type Locale = (typeof supportedLanguages)[number];
export const fallbackLanguage: Locale = "es";

/** Each language is named in itself, so the selector is readable whatever the active language is. */
export const localeNames: Record<Locale, string> = {
  es: "Español",
  en: "English",
};

export function isLocale(value: unknown): value is Locale {
  return supportedLanguages.some((locale) => locale === value);
}
