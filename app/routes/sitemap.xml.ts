import { listSagas } from "~server/db/sagas";
import { listSitemapTitles } from "~server/db/sitemap-titles";
import { getDb } from "~server/runtime-env";
import { sitemapXml } from "~server/sitemap";

// The same for everybody, and a new saga or title can wait, so a shared cache may keep it for an
// hour.
const sitemapHeaders = {
  "Content-Type": "application/xml; charset=utf-8",
  "Cache-Control": "public, max-age=3600",
};

/** The public pages of the site, with an address on the apex domain (ADR-074). */
export async function loader() {
  const db = await getDb();
  const [sagas, titles] = await Promise.all([
    listSagas(db, { search: "", locale: "es" }),
    listSitemapTitles(db),
  ]);
  return new Response(sitemapXml(sagas, titles), { headers: sitemapHeaders });
}
