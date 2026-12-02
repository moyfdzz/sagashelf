import { describe, expect, it } from "vitest";

import { localeOfPath, localizePath } from "~/lib/site-paths";
import { inLanguage, sagaPath } from "~server/locale-path";
import { mediaPath } from "~server/media/slug";
import { trendingPath } from "~server/trending/query";

// `app/lib` and `server/` cannot import each other, so the prefix of a language is written on
// both sides (SAG-311): the server writes the addresses, the app reads them. This keeps them equal.
const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

describe("the addresses the server writes", () => {
  it("are the ones the app reads, in each language", () => {
    const paths = (locale: "es" | "en") => [
      inLanguage("/", locale),
      inLanguage("/privacy", locale),
      sagaPath("star-wars", locale),
      mediaPath("movie", "Dune", id, locale),
      trendingPath({ type: "movie", period: "week" }, locale).split("?")[0] ??
        "",
      trendingPath({ type: "anime", period: "week" }, locale).split("?")[0] ??
        "",
    ];
    for (const locale of ["es", "en"] as const) {
      for (const path of paths(locale)) {
        expect(localeOfPath(path)).toBe(locale);
        expect(localizePath(path, locale)).toBe(path);
      }
    }
  });
});
