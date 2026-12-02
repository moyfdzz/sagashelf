import { sql } from "drizzle-orm";

import type { MediaKind } from "../providers/types";
import type { SqlExecutor } from "./clerk-sync";
import { adultShownSql, localizedTitleSql, sharedTitleSql } from "./titles";

/**
 * A sitemap file holds 50,000 addresses at most (sitemaps.org). The titles leave room for the other
 * pages; past this the least popular ones are left out until the sitemap is split (ADR-074).
 */
export const sitemapTitleLimit = 49_000;

export type SitemapTitle = { id: string; type: MediaKind; title: string };

/**
 * The titles whose page a visitor may open, for the sitemap (SAG-236): the same two rules as the
 * page itself (`getMediaDetail`), so a title listed here never answers 404. A custom title has no
 * page, and an adult one is hidden from a visitor. The name is the Spanish one, as the canonical
 * address (ADR-074). The most popular first, so a cut leaves out the least known.
 */
export async function listSitemapTitles(
  db: SqlExecutor,
  limit: number = sitemapTitleLimit,
): Promise<SitemapTitle[]> {
  const { rows } = await db.execute(sql`
    SELECT m.id, m.type, ${localizedTitleSql("m", "es")} AS title
    FROM media_items m
    WHERE ${sharedTitleSql("m")} AND ${adultShownSql("m", null)}
    ORDER BY m.popularity DESC, m.id
    LIMIT ${limit}
  `);
  return rows.map((row) => ({
    id: String(row.id),
    type: row.type as MediaKind,
    title: String(row.title),
  }));
}
