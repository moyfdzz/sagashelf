import type { Route } from "./+types/sitemap.$part";
import { listSagas } from "~server/db/sagas";
import {
  countSitemapTitleFiles,
  listSitemapTitles,
} from "~server/db/sitemap-titles";
import { getDb } from "~server/runtime-env";
import {
  pagesSitemapXml,
  sitemapHeaders,
  titlesSitemapXml,
} from "~server/sitemap";

/** `pages.xml`, or `titles-N.xml` with N from 1, no leading zero and four digits at most. */
const partPattern = /^(?:pages|titles-([1-9]\d{0,3}))\.xml$/;

const notFound = () => new Response(null, { status: 404 });

/**
 * One file of the sitemap index (SAG-311): the pages, or one file of titles. A file of titles past
 * the last answers 404 after a count, before the query of the titles would sort the catalog to skip
 * it; the first always exists, even for an empty catalog.
 */
export async function loader({ params }: Route.LoaderArgs) {
  const match = partPattern.exec(params.part);
  if (!match) return notFound();
  const db = await getDb();
  if (!match[1]) {
    const sagas = await listSagas(db, { search: "", locale: "es" });
    return new Response(pagesSitemapXml(sagas), { headers: sitemapHeaders });
  }
  const file = Number(match[1]);
  if (file > (await countSitemapTitleFiles(db))) return notFound();
  const titles = await listSitemapTitles(db, file);
  return new Response(titlesSitemapXml(titles), { headers: sitemapHeaders });
}
