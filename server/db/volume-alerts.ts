import { sql } from "drizzle-orm";

import { alertsAllowedSql } from "./alerts-allowed";
import type { SqlExecutor } from "./clerk-sync";
import { maxTitlesPerMessage } from "./episode-alerts";
import { adultShownSql } from "./titles";
import { volumeReleasedEvent } from "../webhooks/events";

/**
 * The most volumes a rise of the count can add and still be news (SAG-103, ADR-082). A series comes
 * out a volume every few months and is asked about every week while someone reads it, so a bigger
 * jump is an editor fixing the count of MangaUpdates: it is taken as it is, with no alert.
 */
export const maxNewVolumesAtOnce = 3;

type AnnounceSummary = {
  /** Series whose count rose and that were marked as told, whoever follows them. */
  series: number;
  /** Messages queued: one per endpoint that has something to hear. */
  messages: number;
  /** Notifications written inside the app: one per person and series. */
  notifications: number;
};

/**
 * Tells people about the new volumes of the manga they read, in ONE statement, the way
 * `announceNewEpisodes` tells the episodes (ADR-030, ADR-082). There is no release date anywhere:
 * the news is that the number of volumes of MangaUpdates (`media_mangaupdates.volume_count`) is now
 * higher than the last one told (`announced_count`).
 *
 * - A count with nothing told yet (a series asked for the first time, or asked about another id) is
 *   taken as it is, silently: the first number is where we start, not news.
 * - A rise is told only while the series is the one MangaDex gives now (`cross_ids`), as on the
 *   title page (SAG-68), and only when it adds at most `maxNewVolumesAtOnce`; either way it is marked.
 *   A fall is never told and leaves the mark where it was, so the same volume is not told twice.
 *
 * Who hears is who hears an episode: the entry is "in progress" with the alerts of the title on
 * (`notify_new_episodes`, the one switch of a title), the account may get alerts, and an adult title
 * only for a person who turned them on. Each gets a notification inside the app, and an endpoint
 * that asked for `volume.released` gets one message with all its series. The keys are made from the
 * volume told, so a repeat queues nothing twice. Wikidata's number never gives an alert (ADR-082).
 */
export async function announceNewVolumes(
  db: SqlExecutor,
): Promise<AnnounceSummary> {
  const { rows } = await db.execute(sql`
    WITH started AS (
      UPDATE media_mangaupdates
      SET announced_count = volume_count
      WHERE announced_count IS NULL AND volume_count IS NOT NULL
      RETURNING media_id
    ),
    risen AS (
      -- The row as it was before this statement, so the first new volume is known.
      UPDATE media_mangaupdates mu
      SET announced_count = mu.volume_count
      FROM media_mangaupdates prev
      WHERE prev.media_id = mu.media_id
        AND mu.announced_count IS NOT NULL
        AND mu.volume_count > mu.announced_count
      RETURNING mu.media_id, mu.series_id, prev.announced_count + 1 AS first, mu.volume_count AS last
    ),
    due AS (
      SELECT risen.*
      FROM risen
      JOIN media_items m ON m.id = risen.media_id
      WHERE m.type = 'manga'
        AND risen.series_id::text = m.cross_ids->>'mangaupdates'
        AND risen.last - risen.first < ${maxNewVolumesAtOnce}::int
    ),
    listeners AS (
      SELECT u.id AS user_id, u.locale, due.media_id, due.series_id, due.first, due.last,
             coalesce(nullif(m.titles ->> u.locale, ''), m.title) AS title,
             -- Both languages, as for the episodes: the inbox shows the one the person has now.
             coalesce(nullif(m.titles ->> 'es', ''), m.title) AS title_es,
             coalesce(nullif(m.titles ->> 'en', ''), m.title) AS title_en
      FROM due
      JOIN media_items m ON m.id = due.media_id
      JOIN library_entries le
        ON le.media_id = due.media_id AND le.status = 'in_progress' AND le.notify_new_episodes
      JOIN users u ON u.id = le.user_id
      WHERE ${adultShownSql("m", sql`u.id`)}
        AND ${alertsAllowedSql("u")}
    ),
    notified AS (
      INSERT INTO notifications (user_id, type, payload, dedupe_key)
      SELECT user_id,
             ${volumeReleasedEvent}::text,
             jsonb_build_object(
               'locale', locale, 'mediaId', media_id, 'title', title,
               'titles', jsonb_build_object('es', title_es, 'en', title_en),
               'first', first, 'last', last
             ),
             -- The series too: after a change of series the same number can be news again.
             'volume:' || media_id::text || ':' || series_id::text || ':' || last::text
      FROM listeners
      ON CONFLICT (user_id, dedupe_key) DO NOTHING
      RETURNING id
    ),
    heard AS (
      SELECT e.id AS endpoint_id, l.locale, l.media_id, l.series_id, l.first, l.last, l.title
      FROM listeners l
      JOIN webhook_endpoints e
        ON e.user_id = l.user_id AND e.enabled
       AND ${volumeReleasedEvent}::text = ANY (e.event_types)
    ),
    ranked AS (
      SELECT heard.*,
             row_number() OVER (PARTITION BY endpoint_id ORDER BY title, media_id) AS pos,
             count(*) OVER (PARTITION BY endpoint_id) AS total
      FROM heard
    ),
    queued AS (
      INSERT INTO outbox (type, payload, idempotency_key, endpoint_id)
      SELECT ${volumeReleasedEvent}::text,
             jsonb_build_object(
               'locale', max(locale),
               'total', max(total),
               'volumes', jsonb_agg(
                 jsonb_build_object('title', title, 'first', first, 'last', last)
                 ORDER BY pos
               ) FILTER (WHERE pos <= ${maxTitlesPerMessage}::int)
             ),
             'volumes:' || endpoint_id::text || ':'
               || md5(string_agg(media_id::text || '@' || series_id::text || '@' || last::text, ',' ORDER BY media_id)),
             endpoint_id
      FROM ranked
      GROUP BY endpoint_id
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id
    )
    SELECT (SELECT count(*) FROM due)::int AS series,
           (SELECT count(*) FROM queued)::int AS messages,
           (SELECT count(*) FROM notified)::int AS notifications,
           (SELECT count(*) FROM started)::int AS started
  `);
  return {
    series: Number(rows[0]?.series ?? 0),
    messages: Number(rows[0]?.messages ?? 0),
    notifications: Number(rows[0]?.notifications ?? 0),
  };
}
