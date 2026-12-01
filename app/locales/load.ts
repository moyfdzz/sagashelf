import type { i18n as I18n } from "i18next";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import type es from "./es.json";
import { isLocale, type Locale } from "./languages";

export type Translation = typeof es;

// A dynamic import each, so the build makes one chunk per language and a page fetches only the
// one it shows (SAG-306). Never import the JSON files statically from code the browser runs.
const translations: Record<Locale, () => Promise<{ default: Translation }>> = {
  es: () => import("./es.json"),
  en: () => import("./en.json"),
};

/** The text of one language. */
export async function loadTranslation(locale: Locale): Promise<Translation> {
  return (await translations[locale]()).default;
}

/**
 * Switches to a language, fetching its text first when the browser does not have it yet. The
 * language may change again while the text is on its way: `stillWanted` is asked after the fetch,
 * so an older switch that ends last does not undo a newer one.
 */
export async function switchLanguage(
  i18n: I18n,
  locale: Locale,
  stillWanted: () => boolean = () => true,
) {
  if (!i18n.hasResourceBundle(locale, "translation")) {
    i18n.addResourceBundle(
      locale,
      "translation",
      await loadTranslation(locale),
    );
  }
  if (stillWanted()) await i18n.changeLanguage(locale);
}

/**
 * Keeps the browser in the language the server answered with. Saving the profile in another
 * language is a navigation without a reload, and the browser has only the text it started with, so
 * the other one is fetched before switching (SAG-306). If it cannot be fetched (a tab left open
 * across a deploy asks for a file the new build no longer has), the page is loaded again: the
 * server already draws it in the new language.
 */
export function useLanguageOf(locale: string) {
  const { i18n } = useTranslation();
  useEffect(() => {
    if (i18n.language === locale || !isLocale(locale)) return;
    let wanted = true;
    switchLanguage(i18n, locale, () => wanted).catch(() => {
      if (wanted) window.location.reload();
    });
    return () => {
      wanted = false;
    };
  }, [locale, i18n]);
}
