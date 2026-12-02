import { describe, expect, it } from "vitest";

import { sitemapXml } from "./sitemap";

const locs = (xml: string) =>
  (xml.match(/<loc>[^<]*<\/loc>/g) ?? []).map((loc) =>
    loc.replace(/<\/?loc>/g, ""),
  );

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

describe("sitemapXml (SAG-245, SAG-236)", () => {
  it("lists the fixed pages, the trending list of each type, each saga and each title, on the apex domain", () => {
    const xml = sitemapXml(
      [{ slug: "naruto" }, { slug: "death-note" }],
      [
        { id, type: "movie", title: "Matrix" },
        { id, type: "anime", title: "Shingeki no Kyojin: Final" },
      ],
    );

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
    // Written by hand, in order: the fixed pages, trending (the default type has the bare address),
    // the sagas and the titles with the address their page has.
    expect(locs(xml)).toEqual([
      "https://sagashelf.app/",
      "https://sagashelf.app/sagas",
      "https://sagashelf.app/community",
      "https://sagashelf.app/credits",
      "https://sagashelf.app/privacy",
      "https://sagashelf.app/terms",
      "https://sagashelf.app/trending",
      "https://sagashelf.app/trending?type=series",
      "https://sagashelf.app/trending?type=anime",
      "https://sagashelf.app/trending?type=book",
      "https://sagashelf.app/trending?type=manga",
      "https://sagashelf.app/sagas/naruto",
      "https://sagashelf.app/sagas/death-note",
      `https://sagashelf.app/media/movie/matrix-${id}`,
      `https://sagashelf.app/media/anime/shingeki-no-kyojin-final-${id}`,
    ]);
  });

  it("never lists a page that is private, asks to stay out, or only redirects", () => {
    const all = locs(sitemapXml([{ slug: "naruto" }], []));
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
      expect(all.some((url) => new URL(url).pathname.startsWith(path))).toBe(
        false,
      );
    }
  });

  it("lists the fixed pages and the trending lists when there is no saga and no title", () => {
    expect(locs(sitemapXml([]))).toHaveLength(11);
  });

  it("escapes what XML reserves, so a strange slug or a query cannot break the file", () => {
    const xml = sitemapXml([{ slug: `a&b<c>"d'` }]);

    expect(xml).toContain("/sagas/a&amp;b&lt;c&gt;&quot;d&apos;</loc>");
    expect(xml).toContain("/trending?type=series</loc>");
    expect(xml).not.toContain("a&b");
  });
});
