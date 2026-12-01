import en from "./en.json";
import es from "./es.json";

// Both languages at once, for the server and the tests. The browser imports `./languages` and
// `./load` instead, so a page does not download the text of the language it does not show (SAG-306).
export {
  fallbackLanguage,
  isLocale,
  localeNames,
  supportedLanguages,
  type Locale,
} from "./languages";

// `es` is the source of truth: `en` must have exactly the same keys (checked by the compiler and by a test).
const english: typeof es = en;

export const resources = {
  es: { translation: es },
  en: { translation: english },
};
