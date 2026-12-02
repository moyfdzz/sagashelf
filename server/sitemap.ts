import type { SitemapTitle } from "./db/sitemap-titles";
import { statsTypes } from "./db/stats";
import { absoluteUrl } from "./host";
import { inLanguage, sagaPath } from "./locale-path";
import { mediaPath } from "./media/slug";
import type { Locale } from "./providers/types";
import { defaultPeriod, trendingPath } from "./trending/query";

/**
 * The same for everybody, and a new saga or title can wait, so a shared cache may keep each file for
 * an hour.
 */
export const sitemapHeaders = {
  "Content-Type": "application/xml; charset=utf-8",
  "Cache-Control": "public, max-age=3600",
};

/** The characters that must not appear as they are inside an XML text. */
const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

/**
 * The public pages that are the same for everybody and may be indexed. `/contact` asks search
 * engines to stay out, and `/search` and the session pages are never listed (ADR-074).
 */
export const sitemapPages = [
  "/",
  "/sagas",
  "/community",
  "/credits",
  "/privacy",
  "/terms",
] as const;

/** The path of a page in a language: each page of the sitemap has one in each (ADR-075). */
type PageInLanguages = (locale: Locale) => string;

/** English first, the language of the bare address and of `x-default`. */
const languages = ["en", "es"] as const satisfies readonly Locale[];

/** The address of a file of the sitemap. */
export const sitemapFilePath = {
  pages: "/sitemap/pages.xml",
  titles: (file: number) => `/sitemap/titles-${file}.xml`,
};

const loc = (path: string) => escapeXml(absoluteUrl(path));

/**
 * Each page in each language, and with each one its alternates: every language and `x-default` on
 * the English one, the same set the page itself gives in its `hreflang` tags (SAG-311, ADR-075).
 * Every address is on the apex domain, never on `www.` or a preview host (ADR-074). A slug is lower
 * case letters, digits and hyphens, but everything is escaped anyway.
 */
function urlsetXml(pages: readonly PageInLanguages[]): string {
  const urls = pages.flatMap((pathOf) => {
    const alternates = [
      ...languages.map(
        (locale) =>
          `    <xhtml:link rel="alternate" hreflang="${locale}" href="${loc(pathOf(locale))}"/>`,
      ),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${loc(pathOf("en"))}"/>`,
    ].join("\n");
    return languages.map(
      (locale) =>
        `  <url>\n    <loc>${loc(pathOf(locale))}</loc>\n${alternates}\n  </url>`,
    );
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join("\n")}
</urlset>
`;
}

/**
 * The sitemap index (SAG-311): the file of the pages and the files of the titles, since two
 * addresses per title would one day pass the 50,000 addresses of one file. No `lastmod`, as in the
 * files themselves (ADR-074).
 */
export function sitemapIndexXml(titleFiles: number): string {
  const files = [
    sitemapFilePath.pages,
    ...Array.from({ length: titleFiles }, (_, index) =>
      sitemapFilePath.titles(index + 1),
    ),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${files.map((path) => `  <sitemap><loc>${loc(path)}</loc></sitemap>`).join("\n")}
</sitemapindex>
`;
}

/**
 * The file of the pages (SAG-245, SAG-236): the fixed pages, the trending list of each type (each
 * has its own canonical address) and each published saga, in both languages.
 */
export function pagesSitemapXml(sagas: readonly { slug: string }[]): string {
  return urlsetXml([
    ...sitemapPages.map(
      (path): PageInLanguages =>
        (locale) =>
          inLanguage(path, locale),
    ),
    ...statsTypes.map(
      (type): PageInLanguages =>
        (locale) =>
          trendingPath({ type, period: defaultPeriod }, locale),
    ),
    ...sagas.map(
      (saga): PageInLanguages =>
        (locale) =>
          sagaPath(saga.slug, locale),
    ),
  ]);
}

/**
 * A file of titles: each title a visitor may open, at its address in each language, which carries
 * the name of that language.
 */
export function titlesSitemapXml(titles: readonly SitemapTitle[]): string {
  return urlsetXml(
    titles.map(
      (title): PageInLanguages =>
        (locale) =>
          mediaPath(title.type, title.titles[locale], title.id, locale),
    ),
  );
}
