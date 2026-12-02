import { initReactI18next } from "react-i18next";
import { createCookie } from "react-router";
import { createI18nextMiddleware } from "remix-i18next";

import { localeOfPath } from "~/lib/site-paths";
import { fallbackLanguage, resources, supportedLanguages } from "~/locales";
import { isLocale, type Locale } from "~/locales/languages";

/** Remembers the language the visitor picked. A preference cookie, not analytics. */
export const localeCookie = createCookie("locale", {
  path: "/",
  sameSite: "lax",
  secure: import.meta.env.PROD,
  httpOnly: true,
  maxAge: 60 * 60 * 24 * 365,
});

// Order: the address of a public page (English bare, Spanish under `/es`, SAG-311), then the
// cookie, then the browser's Accept-Language, then Spanish. The address always wins on a public
// page, so a shared link keeps its language and a search engine sees each language at its own
// address. `?lng=` in the URL is deliberately not used.
export const [i18nextMiddleware, getLocale, getInstance] =
  createI18nextMiddleware({
    detection: {
      supportedLanguages: [...supportedLanguages],
      fallbackLanguage,
      cookie: localeCookie,
      order: ["custom", "cookie", "header"],
      findLocale: ({ request }) =>
        Promise.resolve(localeOfPath(new URL(request.url).pathname)),
    },
    i18next: {
      resources,
      fallbackLng: fallbackLanguage,
      supportedLngs: [...supportedLanguages],
      // React already escapes what it renders.
      interpolation: { escapeValue: false },
    },
    plugins: [initReactI18next],
  });

/** The language of this request as one of ours, for code that needs the type (`Locale`). */
export const localeOf = (context: Parameters<typeof getLocale>[0]): Locale => {
  const locale = getLocale(context);
  return isLocale(locale) ? locale : fallbackLanguage;
};

/** The language the person picked with the switch, from the cookie, or null. */
export async function chosenLocale(request: Request): Promise<Locale | null> {
  const value: unknown = await localeCookie.parse(
    request.headers.get("Cookie"),
  );
  return isLocale(value) ? value : null;
}
