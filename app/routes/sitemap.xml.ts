import { countSitemapTitleFiles } from "~server/db/sitemap-titles";
import { getDb } from "~server/runtime-env";
import { sitemapHeaders, sitemapIndexXml } from "~server/sitemap";

/**
 * The sitemap index of the site (SAG-311, ADR-075): the file of the pages and each file of titles,
 * every address on the apex domain (ADR-074). `robots.txt` names this address.
 */
export async function loader() {
  const titleFiles = await countSitemapTitleFiles(await getDb());
  return new Response(sitemapIndexXml(titleFiles), { headers: sitemapHeaders });
}
