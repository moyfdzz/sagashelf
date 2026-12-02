import { sql } from "drizzle-orm";

import type { Locale, MediaKind } from "../providers/types";
import type { SqlExecutor } from "./clerk-sync";
import { adultShownSql, localizedTitleSql, sharedTitleSql } from "./titles";

/**
 * The titles of one file of the sitemap. Each title is two addresses, one per language (SAG-311,
 * ADR-075), and a file holds 50,000 addresses at most (sitemaps.org): 20,000 titles keep it at
 * 40,000, and each `url` with its three alternates far under the 50 MB a file may weigh.
 */
export const sitemapTitlesPerFile = 20_000;

export type SitemapTitle = {
  id: string;
  type: MediaKind;
  /** The name of the title in each language, the one its address carries there. */
  titles: Record<Locale, string>;
};

/**
 * One file of titles for the sitemap: the titles whose page a visitor may open (SAG-236), by the
 * same two rules as the page itself (`getMediaDetail`), so a title listed here never answers 404. A
 * custom title has no page, and an adult one is hidden from a visitor. With the name of each
 * language as its page has it. In the order of the ids, which are UUID v7 and so the order in which
 * the titles were saved: a title stays in its file, and a new one goes to the last, whatever the
 * popularity does between two files cached at different times.
 */
export async function listSitemapTitles(
  db: SqlExecutor,
  file: number,
  perFile: number = sitemapTitlesPerFile,
): Promise<SitemapTitle[]> {
  const { rows } = await db.execute(sql`
    SELECT m.id, m.type,
      ${localizedTitleSql("m", "en")} AS en,
      ${localizedTitleSql("m", "es")} AS es
    FROM media_items m
    WHERE ${sharedTitleSql("m")} AND ${adultShownSql("m", null)}
    ORDER BY m.id
    LIMIT ${perFile} OFFSET ${(file - 1) * perFile}
  `);
  return rows.map((row) => ({
    id: String(row.id),
    type: row.type as MediaKind,
    titles: { en: String(row.en), es: String(row.es) },
  }));
}

/**
 * How many files of titles the sitemap has, by the same rules as `listSitemapTitles`: one at least,
 * so the index never lists none.
 */
export async function countSitemapTitleFiles(
  db: SqlExecutor,
  perFile: number = sitemapTitlesPerFile,
): Promise<number> {
  const { rows } = await db.execute(sql`
    SELECT count(*)::int AS total
    FROM media_items m
    WHERE ${sharedTitleSql("m")} AND ${adultShownSql("m", null)}
  `);
  return Math.max(1, Math.ceil(Number(rows[0]?.total ?? 0) / perFile));
}
