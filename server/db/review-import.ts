import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { importedPayload } from "./feed";
import { sameTextSql, startedEntrySql } from "./reviews";
import { adultShownSql, sharedTitleSql } from "./titles";
import { reviewImportHours } from "../reviews/import-limits";

/**
 * The import of reviews from a file (SAG-270, ADR-063). Every rule of a written review that needs
 * the database is decided by ONE fragment, `judgedSql`, which the preview and the import read, so
 * the two can never disagree: the title is one we hold (a title a person made for themselves never
 * is) and the person may see, it is in their library in a status that allows a review, they have no
 * review of it yet, and the text is not the text of another of their reviews.
 */

/** One review of the file, after the rules that need no database, with its fingerprint. */
export type ReviewRow = {
  key: string;
  provider: string;
  id: string;
  body: string;
  fingerprint: string;
  spoiler: boolean;
  visibility: "public" | "friends" | "private";
  createdAt: string;
  updatedAt: string;
};

/** What the database says of one review: it may go in, or why not. */
export type ReviewVerdict =
  | "ok"
  | "not_found"
  | "not_started"
  | "exists"
  | "duplicate"
  | "duplicate_text";

/**
 * The CTEs `x` (the reviews of the file, in order) and `judged` (`ord`, `key`, `media_id` and
 * `status`, one row per review). Two reviews of the file that are two ids of one title: the first
 * goes on and the next is a duplicate. Two with the same text: the first that may go in goes in and
 * the next is refused, as a written one would be, so a first copy that is refused for another
 * reason never takes a good one with it.
 */
const judgedSql = (userId: string, rows: readonly ReviewRow[]): SQL => {
  const me = sql`${userId}::uuid`;
  const input = JSON.stringify(rows.map((row, ord) => ({ ord, ...row })));
  return sql`
    x AS (
      SELECT * FROM jsonb_to_recordset(${input}::jsonb) AS x(
        ord int, key text, provider text, id text, body text, fingerprint text, spoiler boolean,
        visibility text, "createdAt" timestamptz, "updatedAt" timestamptz
      )
    ),
    found AS (
      SELECT DISTINCT ON (x.ord) x.ord, m.id AS media_id
      FROM x
      JOIN media_external_ids e ON e.provider::text = x.provider AND e.external_id = x.id
      JOIN media_items m ON m.id = e.media_id AND ${sharedTitleSql("m")}
        AND ${adultShownSql("m", userId)}
      ORDER BY x.ord
    ),
    base AS (
      SELECT x.ord, x.key, x.fingerprint, f.media_id,
        CASE
          WHEN f.media_id IS NULL THEN 'not_found'
          WHEN f.ord > (SELECT min(f2.ord) FROM found f2 WHERE f2.media_id = f.media_id)
            THEN 'duplicate'
          WHEN EXISTS (
            SELECT 1 FROM reviews rv WHERE rv.user_id = ${me} AND rv.media_id = f.media_id
          ) THEN 'exists'
          WHEN NOT ${startedEntrySql(userId, sql`f.media_id`)} THEN 'not_started'
          WHEN ${sameTextSql(userId, sql`x.fingerprint`, sql`f.media_id`)} THEN 'duplicate_text'
          ELSE 'ok'
        END AS status
      FROM x LEFT JOIN found f ON f.ord = x.ord
    ),
    judged AS (
      SELECT b.ord, b.key, b.media_id,
        CASE WHEN b.status = 'ok' AND EXISTS (
          SELECT 1 FROM base earlier
          WHERE earlier.status = 'ok' AND earlier.ord < b.ord
            AND earlier.fingerprint = b.fingerprint
        ) THEN 'duplicate_text' ELSE b.status END AS status
      FROM base b
    )`;
};

/** The import window of `users` is open: no import of reviews in the last day. */
const windowOpenSql = sql`(reviews_imported_at IS NULL
  OR reviews_imported_at <= now() - make_interval(hours => ${reviewImportHours}))`;

/** When this person may import reviews again, or null when they may now. */
export async function nextReviewImportAt(
  db: SqlExecutor,
  userId: string,
): Promise<Date | null> {
  const { rows } = await db.execute(sql`
    SELECT CASE WHEN ${windowOpenSql} THEN NULL
                ELSE reviews_imported_at + make_interval(hours => ${reviewImportHours}) END AS next
    FROM users WHERE id = ${userId}::uuid
  `);
  const next = rows[0]?.next;
  return next === null || next === undefined
    ? null
    : new Date(next as string | Date);
}

export type JudgedReview = { key: string; verdict: ReviewVerdict };

const verdicts = (rows: Record<string, unknown>[]): JudgedReview[] =>
  rows.map((row) => ({
    key: String(row.key),
    verdict: String(row.status) as ReviewVerdict,
  }));

/** What an import of these reviews would do now, written nowhere: the preview. */
export async function judgeReviews(
  db: SqlExecutor,
  userId: string,
  rows: readonly ReviewRow[],
): Promise<JudgedReview[]> {
  if (rows.length === 0) return [];
  const { rows: result } = await db.execute(sql`
    WITH ${judgedSql(userId, rows)}
    SELECT key, status FROM judged ORDER BY ord
  `);
  return verdicts(result);
}

/**
 * `imported`: the reviews written. `too_soon`: the person imported reviews in the last day, so
 * nothing was written.
 */
export type ImportReviewsResult =
  | { status: "imported"; imported: number; judged: JudgedReview[] }
  | { status: "too_soon" };

/**
 * Writes the reviews of the file that pass every rule, in ONE statement, so the file goes in whole
 * or not at all. Each keeps the date of the file and the level the caller passes (private unless
 * the person asked to keep the file's), and gets its `reviewed` event with the id the caller made
 * (`eventIds`, one per review), marked as imported so the feed never shows it (ADR-063) while the
 * title page still lets others like it. The import takes the day of `users.reviews_imported_at`
 * only when it writes a review; it never takes the hourly counter of new reviews.
 */
export async function importReviews(
  db: SqlExecutor,
  userId: string,
  rows: readonly ReviewRow[],
  eventIds: readonly string[],
): Promise<ImportReviewsResult> {
  if (rows.length === 0) return { status: "imported", imported: 0, judged: [] };
  const me = sql`${userId}::uuid`;
  const events = JSON.stringify(eventIds.map((id, ord) => ({ ord, id })));
  const { rows: result } = await db.execute(sql`
    WITH ${judgedSql(userId, rows)},
    ok AS (
      SELECT j.media_id, x.body, x.fingerprint, x.spoiler, x.visibility::privacy_level AS visibility,
             x."createdAt" AS created_at, x."updatedAt" AS updated_at, ev.id AS event_id
      FROM judged j
      JOIN x ON x.ord = j.ord
      JOIN jsonb_to_recordset(${events}::jsonb) AS ev(ord int, id uuid) ON ev.ord = j.ord
      WHERE j.status = 'ok'
    ),
    -- The day is taken in the row of users: the update locks it, so two imports sent together
    -- cannot both write.
    claimed AS (
      UPDATE users SET reviews_imported_at = now()
      WHERE id = ${me} AND ${windowOpenSql} AND EXISTS (SELECT 1 FROM ok)
      RETURNING id
    ),
    inserted AS (
      INSERT INTO reviews (user_id, media_id, body, fingerprint, spoiler, visibility, activity_id,
                           created_at, updated_at)
      SELECT ${me}, media_id, body, fingerprint, spoiler, visibility, event_id, created_at, updated_at
      FROM ok WHERE EXISTS (SELECT 1 FROM claimed)
      ON CONFLICT DO NOTHING
      RETURNING activity_id, media_id, visibility, created_at
    ),
    event AS (
      INSERT INTO activity (id, actor_id, type, media_id, visibility, payload, created_at)
      SELECT activity_id, ${me}, 'reviewed', media_id, visibility,
             ${JSON.stringify(importedPayload)}::jsonb, created_at
      FROM inserted
    )
    -- A review that may go in but was not written: one of the same title was written at the
    -- same moment by another request, so it reads as existing.
    SELECT j.key,
           CASE WHEN j.status = 'ok' AND EXISTS (SELECT 1 FROM claimed)
                     AND j.media_id NOT IN (SELECT media_id FROM inserted)
                THEN 'exists' ELSE j.status END AS status,
           (SELECT count(*) FROM inserted)::int AS inserted,
           EXISTS (SELECT 1 FROM ok) AS any_ok,
           EXISTS (SELECT 1 FROM claimed) AS claimed
    FROM judged j ORDER BY j.ord
  `);
  const [first] = result;
  if (first?.any_ok === true && first.claimed !== true) {
    return { status: "too_soon" };
  }
  return {
    status: "imported",
    imported: Number(first?.inserted ?? 0),
    judged: verdicts(result),
  };
}
