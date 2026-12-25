import { getDb, getPageCache } from "~server/runtime-env";
import { copiedTitleFiles } from "~server/sitemap-copy";
import { sitemapHeaders, sitemapIndexXml } from "~server/sitemap";

/**
 * The sitemap index of the site (SAG-311, ADR-075): the file of the pages and each file of titles,
 * every address on the apex domain (ADR-074). `robots.txt` names this address.
 */
export async function loader() {
  const titleFiles = await copiedTitleFiles(getPageCache(), getDb);
  return new Response(sitemapIndexXml(titleFiles), { headers: sitemapHeaders });
}
