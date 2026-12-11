import i18next from "i18next";
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { HydratedRouter } from "react-router/dom";

import { reportRouterError } from "~/components/ErrorReporting";
import {
  fallbackLanguage,
  isLocale,
  supportedLanguages,
} from "~/locales/languages";
import { loadTranslation } from "~/locales/load";

async function main() {
  // The server decided the language and wrote it in <html lang>; hydrate with the same one. Only its
  // text is fetched: the other language comes if the visitor switches to it (SAG-306).
  const { lang } = document.documentElement;
  const locale = isLocale(lang) ? lang : fallbackLanguage;
  await i18next.use(initReactI18next).init({
    resources: { [locale]: { translation: await loadTranslation(locale) } },
    lng: locale,
    fallbackLng: fallbackLanguage,
    supportedLngs: [...supportedLanguages],
    interpolation: { escapeValue: false },
  });

  startTransition(() => {
    hydrateRoot(
      document,
      <I18nextProvider i18n={i18next}>
        <StrictMode>
          <HydratedRouter onError={reportRouterError} />
        </StrictMode>
      </I18nextProvider>,
    );
  });
}

main().catch(console.error);
