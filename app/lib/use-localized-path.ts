import { useTranslation } from "react-i18next";

import { isLocale } from "~/locales/languages";
import { localizePath } from "./site-paths";

/**
 * A link to a public page keeps the language of the page it is on (SAG-311): from a Spanish page,
 * `/privacy` becomes `/es/privacy`. Any other path is left as it is.
 */
export function useLocalizedPath(): (path: string) => string {
  const { i18n } = useTranslation();
  const locale = isLocale(i18n.language) ? i18n.language : "en";
  return (path) => localizePath(path, locale);
}
