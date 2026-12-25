import type { Route } from "./+types/sitemap.$part";
import { listSagas } from "~server/db/sagas";
import { listSitemapTitles } from "~server/db/sitemap-titles";
import { getDb, getPageCache } from "~server/runtime-env";
import { copiedSitemapFile, copiedTitleFiles } from "~server/sitemap-copy";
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
  // Each file is kept at the edge for an hour, so a crawler that asks again opens no database
  // (SAG-355, ADR-091).
  const cache = getPageCache();
  if (!match[1]) {
    const xml = await copiedSitemapFile(cache, "pages", async () =>
      pagesSitemapXml(
        await listSagas(await getDb(), { search: "", locale: "es" }),
      ),
    );
    return new Response(xml, { headers: sitemapHeaders });
  }
  const file = Number(match[1]);
  if (file > (await copiedTitleFiles(cache, getDb))) return notFound();
  const xml = await copiedSitemapFile(cache, `titles-${file}`, async () =>
    titlesSitemapXml(await listSitemapTitles(await getDb(), file)),
  );
  return new Response(xml, { headers: sitemapHeaders });
}
