import { type SQL, sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { sharedTitleSql } from "./titles";

/** Where the number of volumes a page shows comes from. */
type VolumeSource = "mangaupdates" | "wikidata";

/** The number of volumes of a manga and the source that gave it (SAG-68). */
export type VolumeCount = { count: number; source: VolumeSource };

/**
 * The number of volumes of the manga `alias` (a `media_items` row), as a `jsonb` of `count` and
 * `source`, or null (SAG-68). MangaUpdates first, but only while the series it answered for is the
 * one MangaDex gives now (ADR-080: a row stays when MangaDex drops or changes the link); then
 * Wikidata. The ids are compared as text: the job only asks for an id written without leading
 * zeros, so the two texts are equal exactly when the numbers are, and no cast can fail.
 */
export function volumeCountSql(alias: string): SQL {
  const m = sql.raw(alias);
  return sql`CASE WHEN ${m}.type = 'manga' THEN coalesce(
    (SELECT jsonb_build_object('count', mu.volume_count, 'source', 'mangaupdates')
     FROM media_mangaupdates mu
     WHERE mu.media_id = ${m}.id AND mu.volume_count IS NOT NULL
       AND mu.series_id::text = ${m}.cross_ids->>'mangaupdates'),
    (SELECT jsonb_build_object('count', w.volume_count, 'source', 'wikidata')
     FROM media_wikidata w
     WHERE w.media_id = ${m}.id AND w.volume_count IS NOT NULL)) END`;
}

/** The `jsonb` of `volumeCountSql` as read from a row. */
export function readVolumeCount(value: unknown): VolumeCount | null {
  if (typeof value !== "object" || value === null) return null;
  const { count, source } = value as { count?: unknown; source?: unknown };
  return typeof count === "number" &&
    (source === "mangaupdates" || source === "wikidata")
    ? { count, source }
    : null;
}

/**
 * A manga whose number of volumes is due, with the id of its series in MangaUpdates, and whether
 * somebody reads it with its alerts on (then it is asked again sooner, SAG-103).
 */
export type SeriesToCheck = {
  mediaId: string;
  seriesId: number;
  followed: boolean;
};

/**
 * How often a series somebody reads with its alerts on is asked about (SAG-103, ADR-082): its new
 * volume is told at most this late. Any other series still coming out waits 30 days (the job).
 */
export const followedRecheckDays = 7;

/**
 * The manga to ask MangaUpdates about (SAG-327, ADR-080): those MangaDex gave a series id for that
 * were never asked, or were asked about another id, or are due again and still coming out. Those
 * in somebody's library go first. A series with a count that somebody reads with its alerts on
 * (`followed`) is asked every `followedRecheckDays`, and is due a week after its last check even if
 * it was set for 30 days before somebody started it (SAG-103); one with no count (a webtoon) waits
 * its 30 days, since it can give no alert. One that failed waits its day like any other.
 */
export async function findSeriesToCheck(
  db: SqlExecutor,
  limit: number,
): Promise<SeriesToCheck[]> {
  const { rows } = await db.execute(sql`
    SELECT m.id AS media_id, (m.cross_ids->>'mangaupdates')::bigint AS series_id, f.followed
    FROM media_items m
    LEFT JOIN media_mangaupdates mu ON mu.media_id = m.id
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT 1 FROM library_entries le
        WHERE le.media_id = m.id AND le.status = 'in_progress' AND le.notify_new_episodes
      ) AS followed
    ) f
    WHERE ${sharedTitleSql("m")} AND m.type = 'manga'
      AND coalesce(m.cross_ids->>'mangaupdates', '') ~ '^[1-9][0-9]{0,14}$'
      AND (mu.media_id IS NULL
           -- A CASE, so the cast runs only on a text the pattern above accepted: Postgres does
           -- not promise the order of the conditions of a WHERE (SAG-327's review).
           OR mu.series_id <> CASE WHEN m.cross_ids->>'mangaupdates' ~ '^[1-9][0-9]{0,14}$'
                                   THEN (m.cross_ids->>'mangaupdates')::bigint END
           OR (NOT mu.final AND mu.next_check_at <= now())
           OR (NOT mu.final AND f.followed AND mu.volume_count IS NOT NULL
               AND mu.next_check_at > now() + make_interval(days => ${followedRecheckDays}::int)))
    ORDER BY EXISTS (SELECT 1 FROM library_entries le WHERE le.media_id = m.id) DESC,
             -- A followed series is due a week after its last check, not when its 30 days end.
             CASE WHEN f.followed AND mu.volume_count IS NOT NULL
                  THEN least(mu.next_check_at,
                             mu.checked_at + make_interval(days => ${followedRecheckDays}::int))
                  ELSE mu.next_check_at END NULLS FIRST,
             m.id
    LIMIT ${limit}
  `);
  return rows.map((row) => ({
    mediaId: String(row.media_id),
    seriesId: Number(row.series_id),
    followed: row.followed === true,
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
        final = EXCLUDED.final, checked_at = now(), next_check_at = EXCLUDED.next_check_at,
        -- The volume told is about the series asked; another series starts again (SAG-103).
        announced_count = CASE WHEN media_mangaupdates.series_id = EXCLUDED.series_id
                               THEN media_mangaupdates.announced_count END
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
      announced_count = CASE WHEN media_mangaupdates.series_id = EXCLUDED.series_id
                             THEN media_mangaupdates.announced_count END,
      series_id = EXCLUDED.series_id, next_check_at = EXCLUDED.next_check_at
  `);
}
