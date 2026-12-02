import type { SitemapTitle } from "./db/sitemap-titles";
import { statsTypes } from "./db/stats";
import { absoluteUrl } from "./host";
import { mediaPath } from "./media/slug";
import { defaultPeriod, trendingPath } from "./trending/query";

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

/**
 * The sitemap of the public pages (SAG-245, SAG-236): the fixed pages, the trending list of each
 * type (each has its own canonical address), each published saga and each title a visitor may
 * open, at its English address (SAG-311; the Spanish ones come with their `hreflang`). Every address is on the apex domain, never on `www.` or a
 * preview host, so a search engine is given one address for each page. A slug is lower case
 * letters, digits and hyphens, but everything is escaped anyway.
 */
export function sitemapXml(
  sagas: readonly { slug: string }[],
  titles: readonly SitemapTitle[] = [],
): string {
  const paths = [
    ...sitemapPages,
    ...statsTypes.map((type) =>
      trendingPath({ type, period: defaultPeriod }, "en"),
    ),
    ...sagas.map((saga) => `/sagas/${saga.slug}`),
    ...titles.map((title) =>
      mediaPath(title.type, title.title, title.id, "en"),
    ),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => `  <url><loc>${escapeXml(absoluteUrl(path))}</loc></url>`).join("\n")}
</urlset>
`;
}
