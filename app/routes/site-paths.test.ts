import { describe, expect, it } from "vitest";

import { languageAlternates } from "~/lib/meta";
import { localeOfPath, localizePath } from "~/lib/site-paths";
import { inLanguage, pageAddresses, sagaPath } from "~server/locale-path";
import { mediaPath } from "~server/media/slug";
import { pagesSitemapXml, titlesSitemapXml } from "~server/sitemap";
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

describe("the alternates of a page and of the sitemap (SAG-311)", () => {
  // The tags of a page are written in `app/lib/meta.ts` and the sitemap in `server/sitemap.ts`;
  // Google reads both as the same set, so a page and its entry in the sitemap must name the same
  // languages and addresses.
  const fromSitemap = (xml: string, loc: string) => {
    const url = (xml.match(/<url>[\s\S]*?<\/url>/g) ?? []).find((entry) =>
      entry.includes(`<loc>${loc}</loc>`),
    );
    return [
      ...(url ?? "").matchAll(
        /<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g,
      ),
    ]
      .map((match) => `${match[1]} ${match[2]}`)
      .sort();
  };
  const fromPage = (pathOf: (locale: "es" | "en") => string) =>
    languageAlternates(pageAddresses(pathOf, "en").languageUrls)
      .map((tag) => tag as { hrefLang: string; href: string })
      .map((tag) => `${tag.hrefLang} ${tag.href}`)
      .sort();

  it("are the same for a saga, in each of its addresses", () => {
    const xml = pagesSitemapXml([{ slug: "star-wars" }]);
    const page = fromPage((locale) => sagaPath("star-wars", locale));

    expect(page).toHaveLength(3);
    expect(fromSitemap(xml, "https://sagashelf.app/sagas/star-wars")).toEqual(
      page,
    );
    expect(
      fromSitemap(xml, "https://sagashelf.app/es/sagas/star-wars"),
    ).toEqual(page);
  });

  it("are the same for a title, whose words change with the language", () => {
    const titles = { en: "Spirited Away", es: "El viaje de Chihiro" };
    const xml = titlesSitemapXml([{ id, type: "anime", titles }]);

    expect(
      fromSitemap(xml, `https://sagashelf.app/media/anime/spirited-away-${id}`),
    ).toEqual(
      fromPage((locale) => mediaPath("anime", titles[locale], id, locale)),
    );
  });
});
