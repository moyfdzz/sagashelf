import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { sharedTitleSql } from "./titles";

/** A manga whose number of volumes is due, with the id of its series in MangaUpdates. */
export type SeriesToCheck = { mediaId: string; seriesId: number };

/**
 * The manga to ask MangaUpdates about (SAG-327, ADR-080): those MangaDex gave a series id for that
 * were never asked, or were asked about another id, or are due again and still coming out. Those
 * in somebody's library go first.
 */
export async function findSeriesToCheck(
  db: SqlExecutor,
  limit: number,
): Promise<SeriesToCheck[]> {
  const { rows } = await db.execute(sql`
    SELECT m.id AS media_id, (m.cross_ids->>'mangaupdates')::bigint AS series_id
    FROM media_items m
    LEFT JOIN media_mangaupdates mu ON mu.media_id = m.id
    WHERE ${sharedTitleSql("m")} AND m.type = 'manga'
      AND coalesce(m.cross_ids->>'mangaupdates', '') ~ '^[1-9][0-9]{0,14}$'
      AND (mu.media_id IS NULL
           -- A CASE, so the cast runs only on a text the pattern above accepted: Postgres does
           -- not promise the order of the conditions of a WHERE (SAG-327's review).
           OR mu.series_id <> CASE WHEN m.cross_ids->>'mangaupdates' ~ '^[1-9][0-9]{0,14}$'
                                   THEN (m.cross_ids->>'mangaupdates')::bigint END
           OR (NOT mu.final AND mu.next_check_at <= now()))
    ORDER BY EXISTS (SELECT 1 FROM library_entries le WHERE le.media_id = m.id) DESC,
             mu.next_check_at NULLS FIRST, m.id
    LIMIT ${limit}
  `);
  return rows.map((row) => ({
    mediaId: String(row.media_id),
    seriesId: Number(row.series_id),
  }));
}

/** What MangaUpdates said about a series, or that it could not be asked. */
export type VolumeCountToSave = SeriesToCheck & {
  /** False: the call failed, so what we knew is kept and only the next try is set. */
  answered: boolean;
  volumeCount: number | null;
  final: boolean;
  nextCheckAt: Date;
};

/**
 * Saves a run in one statement: the answers replace what we held, and a series that could not be
 * asked keeps its count and waits until its `nextCheckAt` (unless it now has another id, whose count
 * we do not know).
 */
export async function saveVolumeCounts(
  db: SqlExecutor,
  rows: readonly VolumeCountToSave[],
): Promise<void> {
  if (rows.length === 0) return;
  const payload = (answered: boolean) =>
    JSON.stringify(
      rows
        .filter((row) => row.answered === answered)
        .map((row) => ({
          media_id: row.mediaId,
          series_id: row.seriesId,
          volume_count: row.volumeCount,
          final: row.final,
          next_check_at: row.nextCheckAt.toISOString(),
        })),
    );
  await db.execute(sql`
    WITH answered AS (
      INSERT INTO media_mangaupdates
        (media_id, series_id, volume_count, final, checked_at, next_check_at)
      SELECT media_id, series_id, volume_count, final, now(), next_check_at
      FROM jsonb_to_recordset(${payload(true)}::jsonb) AS x(
        media_id uuid, series_id bigint, volume_count int, final boolean,
        next_check_at timestamptz)
      ON CONFLICT (media_id) DO UPDATE SET
        series_id = EXCLUDED.series_id, volume_count = EXCLUDED.volume_count,
        final = EXCLUDED.final, checked_at = now(), next_check_at = EXCLUDED.next_check_at
      RETURNING 1
    )
    INSERT INTO media_mangaupdates (media_id, series_id, next_check_at)
    SELECT media_id, series_id, next_check_at
    FROM jsonb_to_recordset(${payload(false)}::jsonb) AS x(
      media_id uuid, series_id bigint, next_check_at timestamptz)
    ON CONFLICT (media_id) DO UPDATE SET
      volume_count = CASE WHEN media_mangaupdates.series_id = EXCLUDED.series_id
                          THEN media_mangaupdates.volume_count END,
      final = media_mangaupdates.final AND media_mangaupdates.series_id = EXCLUDED.series_id,
      series_id = EXCLUDED.series_id, next_check_at = EXCLUDED.next_check_at
  `);
}
