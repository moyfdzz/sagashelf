import { useTranslation } from "react-i18next";
import { useLocation, useMatches } from "react-router";

import { localizePath } from "~/lib/site-paths";
import {
  localeNames,
  supportedLanguages,
  type Locale,
} from "~/locales/languages";

/** The address of this page in each language, when the page gives it (a title: its slug changes). */
type Alternates = Record<Locale, string>;

function isAlternates(value: unknown): value is Alternates {
  if (typeof value !== "object" || value === null) return false;
  return supportedLanguages.every(
    (locale) => typeof (value as Record<string, unknown>)[locale] === "string",
  );
}

/** The `alternates` of the deepest page that has them, or null. */
function useAlternates(): Alternates | null {
  const matches = useMatches();
  for (const match of [...matches].reverse()) {
    const data: unknown = match.loaderData;
    if (typeof data === "object" && data !== null && "alternates" in data) {
      const { alternates } = data;
      if (isAlternates(alternates)) return alternates;
    }
  }
  return null;
}

/**
 * One plain form per language (no JavaScript needed): each posts to /api/locale, which saves the
 * choice in a cookie (and, for a signed-in person, as the language of the account, SAG-215) and
 * goes to the page in that language (SAG-311). A public page has an address
 * per language, so the way back is that address; any other page has one address and reads the
 * cookie, so the way back is the same page.
 */
export function LanguageSwitcher() {
  const { t, i18n } = useTranslation();
  const { pathname, search } = useLocation();
  const alternates = useAlternates();

  return (
    <div role="group" aria-label={t("language.label")} className="flex gap-1">
      {supportedLanguages.map((locale) => (
        <form key={locale} method="post" action="/api/locale">
          <input
            type="hidden"
            name="redirectTo"
            value={
              alternates
                ? `${alternates[locale]}${search}`
                : localizePath(`${pathname}${search}`, locale)
            }
          />
          <button
            type="submit"
            name="locale"
            value={locale}
            lang={locale}
            // The visible text is `ES` or `EN` below 1280 px, so the name says the whole word.
            aria-label={localeNames[locale]}
            aria-pressed={i18n.language === locale}
            className={`min-h-10 rounded-md px-2 py-1 text-sm font-semibold transition-colors ${
              i18n.language === locale
                ? "bg-accent text-accent-fg"
                : "text-fg-muted hover:bg-fg/10 hover:text-accent"
            }`}
          >
            {/* The code on a phone, where there is no room for the word (SAG-104); the name from
                1280 px up. Both are hidden from a screen reader, which reads the label above. */}
            <span aria-hidden="true" className="xl:hidden">
              {locale.toUpperCase()}
            </span>
            <span aria-hidden="true" className="hidden xl:inline">
              {localeNames[locale]}
            </span>
          </button>
        </form>
      ))}
    </div>
  );
}
