import { describe, expect, it } from "vitest";

import { pagesSitemapXml, sitemapIndexXml, titlesSitemapXml } from "./sitemap";

const locs = (xml: string) =>
  (xml.match(/<loc>[^<]*<\/loc>/g) ?? []).map((loc) =>
    loc.replace(/<\/?loc>/g, ""),
  );

/** Each `url` of a file: its address and its alternates, by language. */
const urls = (xml: string) =>
  (xml.match(/<url>[\s\S]*?<\/url>/g) ?? []).map((url) => ({
    loc: url.match(/<loc>([^<]*)<\/loc>/)?.[1],
    alternates: Object.fromEntries(
      [
        ...url.matchAll(
          /<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g,
        ),
      ].map((match) => [match[1], match[2]]),
    ),
  }));

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const site = "https://sagashelf.app";

describe("the sitemap index (SAG-311)", () => {
  it("lists the file of the pages and each file of titles, on the apex domain", () => {
    const xml = sitemapIndexXml(3);

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
    expect(locs(xml)).toEqual([
      `${site}/sitemap/pages.xml`,
      `${site}/sitemap/titles-1.xml`,
      `${site}/sitemap/titles-2.xml`,
      `${site}/sitemap/titles-3.xml`,
    ]);
    expect(xml).not.toContain("lastmod");
  });
});

describe("the file of the pages (SAG-245, SAG-236, SAG-311)", () => {
  it("lists every fixed page, trending list and saga in both languages, English first", () => {
    const xml = pagesSitemapXml([{ slug: "naruto" }, { slug: "death-note" }]);

    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    );
    // Written by hand, in order: the fixed pages, trending (the default type has the bare address)
    // and the sagas, each English and then Spanish.
    expect(locs(xml)).toEqual([
      `${site}/`,
      `${site}/es`,
      `${site}/sagas`,
      `${site}/es/sagas`,
      `${site}/community`,
      `${site}/es/community`,
      `${site}/credits`,
      `${site}/es/credits`,
      `${site}/privacy`,
      `${site}/es/privacy`,
      `${site}/terms`,
      `${site}/es/terms`,
      `${site}/trending`,
      `${site}/es/trending`,
      `${site}/trending?type=series`,
      `${site}/es/trending?type=series`,
      `${site}/trending?type=anime`,
      `${site}/es/trending?type=anime`,
      `${site}/trending?type=book`,
      `${site}/es/trending?type=book`,
      `${site}/trending?type=manga`,
      `${site}/es/trending?type=manga`,
      `${site}/sagas/naruto`,
      `${site}/es/sagas/naruto`,
      `${site}/sagas/death-note`,
      `${site}/es/sagas/death-note`,
    ]);
  });

  it("gives each address every language, itself included, and x-default on the English one", () => {
    const [english, spanish] = urls(pagesSitemapXml([{ slug: "naruto" }]))
      .filter((url) => url.loc?.endsWith("/sagas/naruto"))
      .map((url) => url);

    const alternates = {
      en: `${site}/sagas/naruto`,
      es: `${site}/es/sagas/naruto`,
      "x-default": `${site}/sagas/naruto`,
    };
    expect(english).toEqual({ loc: `${site}/sagas/naruto`, alternates });
    expect(spanish).toEqual({ loc: `${site}/es/sagas/naruto`, alternates });
  });

  it("gives the home its two addresses as alternates", () => {
    const [home] = urls(pagesSitemapXml([]));

    expect(home?.alternates).toEqual({
      en: `${site}/`,
      es: `${site}/es`,
      "x-default": `${site}/`,
    });
  });

  it("never lists a page that is private, asks to stay out, or only redirects", () => {
    const all = locs(pagesSitemapXml([{ slug: "naruto" }]));
    for (const path of [
      "/contact",
      "/search",
      "/sign-in",
      "/sign-up",
      "/library",
      "/settings",
      "/admin",
      "/u/",
      "/media/open",
      "/notifications",
      "/recommendations",
    ]) {
      expect(
        all.some((url) =>
          new URL(url).pathname.replace(/^\/es(?=\/|$)/, "").startsWith(path),
        ),
      ).toBe(false);
    }
  });

  it("lists the fixed pages and the trending lists in both languages when there is no saga", () => {
    expect(locs(pagesSitemapXml([]))).toHaveLength(22);
  });

  it("escapes what XML reserves, so a strange slug or a query cannot break the file", () => {
    const xml = pagesSitemapXml([{ slug: `a&b<c>"d'` }]);

    expect(xml).toContain("/sagas/a&amp;b&lt;c&gt;&quot;d&apos;</loc>");
    expect(xml).toContain('/es/sagas/a&amp;b&lt;c&gt;&quot;d&apos;"/>');
    expect(xml).toContain("/trending?type=series</loc>");
    expect(xml).not.toContain("a&b");
  });
});

describe("a file of titles (SAG-236, SAG-311)", () => {
  it("lists each title at its address in each language, with the name of that language", () => {
    const xml = titlesSitemapXml([
      { id, type: "movie", titles: { en: "The Matrix", es: "Matrix" } },
      {
        id,
        type: "anime",
        titles: { en: "Attack on Titan", es: "Ataque a los Titanes" },
      },
    ]);

    expect(urls(xml)).toEqual([
      {
        loc: `${site}/media/movie/the-matrix-${id}`,
        alternates: {
          en: `${site}/media/movie/the-matrix-${id}`,
          es: `${site}/es/media/movie/matrix-${id}`,
          "x-default": `${site}/media/movie/the-matrix-${id}`,
        },
      },
      {
        loc: `${site}/es/media/movie/matrix-${id}`,
        alternates: {
          en: `${site}/media/movie/the-matrix-${id}`,
          es: `${site}/es/media/movie/matrix-${id}`,
          "x-default": `${site}/media/movie/the-matrix-${id}`,
        },
      },
      {
        loc: `${site}/media/anime/attack-on-titan-${id}`,
        alternates: {
          en: `${site}/media/anime/attack-on-titan-${id}`,
          es: `${site}/es/media/anime/ataque-a-los-titanes-${id}`,
          "x-default": `${site}/media/anime/attack-on-titan-${id}`,
        },
      },
      {
        loc: `${site}/es/media/anime/ataque-a-los-titanes-${id}`,
        alternates: {
          en: `${site}/media/anime/attack-on-titan-${id}`,
          es: `${site}/es/media/anime/ataque-a-los-titanes-${id}`,
          "x-default": `${site}/media/anime/attack-on-titan-${id}`,
        },
      },
    ]);
  });

  it("is a valid empty file when there is no title", () => {
    expect(urls(titlesSitemapXml([]))).toEqual([]);
    expect(titlesSitemapXml([])).toContain("</urlset>");
  });
});
