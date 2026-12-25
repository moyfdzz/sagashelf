import type { SqlExecutor } from "./db/clerk-sync";
import { countSitemapTitleFiles } from "./db/sitemap-titles";
import { edgeKey, withEdgeCopy } from "./trending/edge-copy";

/**
 * The files of the sitemap kept at the edge for an hour (SAG-355, ADR-091), the time a shared cache
 * may already keep them (`sitemapHeaders`). The Worker runs before that cache, so without a copy of
 * its own every request for a file opened the database.
 */
const sitemapCopySeconds = 60 * 60;

/** How many files of titles the sitemap has. */
export function copiedTitleFiles(
  cache: Cache | null,
  openDb: () => Promise<SqlExecutor>,
): Promise<number> {
  return withEdgeCopy<number>({
    cache,
    key: edgeKey("sitemap", "v1", { part: "count" }),
    seconds: sitemapCopySeconds,
    parse: (body) =>
      Number.isInteger(body) && Number(body) >= 1 ? Number(body) : null,
    load: async () => countSitemapTitleFiles(await openDb()),
  });
}

/** The XML of one file, written by `write` only when there is no copy. */
export function copiedSitemapFile(
  cache: Cache | null,
  part: string,
  write: () => Promise<string>,
): Promise<string> {
  return withEdgeCopy<string>({
    cache,
    key: edgeKey("sitemap", "v1", { part }),
    seconds: sitemapCopySeconds,
    parse: (body) => (typeof body === "string" && body !== "" ? body : null),
    load: write,
  });
}
