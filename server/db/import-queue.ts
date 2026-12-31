import { sql } from "drizzle-orm";

import { alertsAllowedSql } from "./alerts-allowed";
import type { SqlExecutor } from "./clerk-sync";
import { utcToday } from "./daily-counter";
import { importFinishedType } from "../library/import-notice";
import { importsPerDay, maxWaitingTitles } from "../library/import-limits";

/**
 * The queue of the titles of an import that only a provider knows (SAG-241, ADR-047). Every function
 * is one statement. A person's id always comes from the session or from a row of the queue, never
 * from a file.
 */

// Neon (HTTP) and `pg` both answer a raw statement with `{ rows }`.
type RawRows = { rows: Record<string, unknown>[] };

/** Why a title was left out, shown to the person. Each has its text under settings.import.reasons. */
export type QueueSkipReason =
  | "invalid"
  | "no_source"
  | "duplicate"
  | "unsupported_provider"
  | "not_found"
  | "failed";

/** A title that waits for its turn, with the entry to write once it is saved. */
type PendingRow = { position: number; title: string; entry: unknown };
type SkippedRow = {
  position: number;
  title: string;
  reason: QueueSkipReason;
};

type NewImportJob = {
  replace: boolean;
  keepVisibility: boolean;
  locale: "es" | "en";
  total: number;
  /** What the upload already wrote, for the summary. */
  written: { added: number; replaced: number; kept: number };
  pending: readonly PendingRow[];
  skipped: readonly SkippedRow[];
};

/**
 * Rows a run takes, and the people they are shared between in equal parts (SAG-331, ADR-090): one
 * person alone takes them all, which is the 300 new titles of a day (ADR-035), and six take 50 each.
 * The run is hourly and bound by its own time limit (`importTimeLimitMs`), not by the subrequests:
 * these numbers were 5 rows from 2 people while a run had the 50 subrequests of Workers Free. If the
 * account went back to that plan, a run would pass them.
 */
export type ClaimLimits = { rowsPerRun: number; peoplePerRun: number };
const claimLimits: ClaimLimits = { rowsPerRun: 300, peoplePerRun: 6 };
/** Times a provider may not answer for a title before it is listed as failed. */
const maxAttempts = 3;

/**
 * Whether these many more titles fit in what a person may have waiting (`maxWaitingTitles`,
 * SAG-368), counted over all their imports. A file that adds none always fits, also for a person
 * who is over the cap already (their imports from before it existed). Written once for the question
 * asked before anything is written and for the statement that queues.
 */
const hasRoomSql = (
  userId: string,
  adding: number,
) => sql`(${adding}::int = 0 OR (
  SELECT count(*) FROM import_rows w JOIN import_jobs wj ON wj.id = w.job_id
  WHERE wj.user_id = ${userId}::uuid AND w.state = 'pending'
) + ${adding}::int <= ${maxWaitingTitles}::int)`;

/**
 * Asked before an import writes anything, so a file that does not fit changes nothing at all.
 * `enqueueImport` asks again in its own statement.
 */
export async function hasRoomInQueue(
  db: SqlExecutor,
  userId: string,
  adding: number,
): Promise<boolean> {
  const { rows } = (await db.execute(
    sql`SELECT ${hasRoomSql(userId, adding)} AS room`,
  )) as RawRows;
  return rows[0]?.room === true;
}

/** How long an import holds its person (`startImport`): far longer than a request writes a file. */
const importHoldSeconds = 60;

/**
 * `busy`: another import of the person is being written. `limit`: the imports of the day are
 * spent. An import that started gets its hold: the time it holds the person until, as the database
 * wrote it, which names this import when the person is let go.
 */
export type ImportStart = { hold: string } | "busy" | "limit" | "gone";

/**
 * Starts an import of a person, before anything of the file is written (SAG-368): takes one of
 * their imports of the UTC day (`importsPerDay`) and holds the person for a minute, in one
 * statement, so of two imports sent in the same instant one starts and the other is refused with
 * nothing taken. The second one waits for the lock of the row and reads it again, held; its own
 * picture of the row (`found`) is the one from before, so a refusal that is not the day's is
 * `busy`. With one import of a person at a time, the count of what waits (`hasRoomSql`) is never
 * read by two uploads at once. `enqueueImport` lets the person go, and so does `cancelImport`,
 * each only while the hold is still the one of its import: an import that outlived its minute must
 * not let go the next one of the person, which holds them by then.
 *
 * An erasure that commits while this statement waits has started the counter and the hold again,
 * so the update asks about the erasure itself, on the row it reads again; the answer is then
 * `busy`, since the picture from before still shows the account.
 */
export async function startImport(
  db: SqlExecutor,
  userId: string,
): Promise<ImportStart> {
  const { rows } = (await db.execute(sql`
    WITH found AS (
      SELECT id,
             (imports_day = ${utcToday()} AND imports_count >= ${importsPerDay}::int) AS spent
      FROM users WHERE id = ${userId}::uuid AND deleted_at IS NULL
    ),
    started AS (
      UPDATE users SET
        imports_count = CASE WHEN imports_day = ${utcToday()} THEN imports_count + 1 ELSE 1 END,
        imports_day = ${utcToday()},
        import_busy_until = now() + make_interval(secs => ${importHoldSeconds}::int)
      WHERE id IN (SELECT id FROM found)
        AND deleted_at IS NULL
        AND (import_busy_until IS NULL OR import_busy_until <= now())
        AND (imports_day IS DISTINCT FROM ${utcToday()} OR imports_count < ${importsPerDay}::int)
      RETURNING import_busy_until::text AS hold
    )
    SELECT (SELECT count(*) FROM found)::int AS found,
           coalesce((SELECT bool_or(spent) FROM found), false) AS spent,
           (SELECT hold FROM started) AS hold
  `)) as RawRows;
  const row = rows[0] ?? {};
  if (typeof row.hold === "string") return { hold: row.hold };
  if (Number(row.found) === 0) return "gone";
  return row.spent === true ? "limit" : "busy";
}

/**
 * Ends an import that queued nothing (it did not fit, or it failed): the person is let go, and
 * with `refund` the import of the day is given back, never under zero and only on the day it was
 * taken. Only while the hold is still the one of this import (`startImport`), so one that outlived
 * it changes nothing of the next. One statement.
 */
export async function cancelImport(
  db: SqlExecutor,
  userId: string,
  hold: string,
  refund: boolean,
): Promise<void> {
  const count = refund
    ? sql`CASE WHEN imports_day = ${utcToday()}
               THEN greatest(imports_count - 1, 0) ELSE imports_count END`
    : sql`imports_count`;
  await db.execute(sql`
    UPDATE users SET import_busy_until = NULL, imports_count = ${count}
    WHERE id = ${userId}::uuid AND import_busy_until = ${hold}::timestamptz
  `);
}

/**
 * Creates the job and its rows in one statement, so a file is queued whole or not at all. The rows
 * of the titles that wait carry the entry; the rows left out carry the reason. Gives null, and
 * writes nothing, when the person already has too many titles waiting (`hasRoomSql`). The count is
 * the one of the moment the statement starts: it is exact because an import holds its person from
 * `startImport` until this statement, which lets them go whether or not the file was queued (given
 * the `hold` of that import, and only while it is still the person's).
 */
export async function enqueueImport(
  db: SqlExecutor,
  userId: string,
  job: NewImportJob,
  hold: string | null = null,
): Promise<string | null> {
  const rows = [
    ...job.pending.map((row) => ({
      position: row.position,
      title: row.title,
      state: "pending",
      reason: null,
      entry: row.entry,
    })),
    ...job.skipped.map((row) => ({
      position: row.position,
      title: row.title,
      state: "skipped",
      reason: row.reason,
      entry: null,
    })),
  ];
  const { rows: made } = (await db.execute(sql`
    WITH job AS (
      INSERT INTO import_jobs
        (user_id, replace, keep_visibility, locale, total, added, replaced, kept, finished_at)
      SELECT ${userId}::uuid, ${job.replace}::boolean, ${job.keepVisibility}::boolean,
             ${job.locale}::text, ${job.total}::int,
             ${job.written.added}::int, ${job.written.replaced}::int, ${job.written.kept}::int,
             -- Nothing waits: the person sees the whole result at once, so no notice is sent.
             CASE WHEN ${job.pending.length}::int = 0 THEN now() END
      WHERE ${hasRoomSql(userId, job.pending.length)}
      RETURNING id
    ),
    queued AS (
      INSERT INTO import_rows (job_id, position, title, state, reason, entry)
      SELECT job.id, x.position, x.title, x.state, x.reason, x.entry
      FROM job CROSS JOIN jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS x(position int, title text, state text, reason text, entry jsonb)
      RETURNING 1
    ),
    let_go AS (
      UPDATE users SET import_busy_until = NULL
      WHERE id = ${userId}::uuid AND import_busy_until = ${hold}::timestamptz
      RETURNING 1
    )
    SELECT id FROM job
  `)) as RawRows;
  const id = made[0]?.id;
  return id === undefined ? null : String(id);
}

/** One title taken from the queue, with what its job asked for. */
export type ClaimedRow = {
  id: string;
  jobId: string;
  userId: string;
  position: number;
  title: string;
  entry: unknown;
  attempts: number;
  replace: boolean;
  keepVisibility: boolean;
  locale: "es" | "en";
};

/**
 * Takes the titles that are due, for the run of the queue: at most `rowsPerRun`, from at most
 * `peoplePerRun` people, the same number for each (the rows of a run
 * divided by the people who wait, so a person alone takes them all), and only
 * from the oldest job of a person that has something due (a job whose rows are all paused or
 * waiting after a failure does not hold back a newer one). Each is leased for 15 minutes
 * (`retry_at`), so a second run that starts meanwhile does not take it again, and a run that dies
 * leaves the title to be taken later. An erased account has nothing here: its jobs went with it.
 *
 * The people of a run are the ones served least recently (SAG-368), a person never served first
 * and the older import first among equals; the statement writes the time on each person it took
 * from (`import_served_at`). So when more people wait than a run takes, the ones left out come
 * first in the next run, instead of the same oldest imports winning every hour until they end.
 * A suspended or banned account keeps its rows and none is taken (SAG-368): the person cannot open
 * the app, so nothing is fetched or written for them until the restriction is lifted.
 *
 * Two runs that start in the same instant read the same rows as due. The update asks again whether
 * each row is still due: the second run waits for the first one's lock, reads the row with its new
 * lease and leaves it (SAG-368). A lock that skips taken rows cannot be used in a query with window
 * functions.
 */
export async function claimImportRows(
  db: SqlExecutor,
  limits: ClaimLimits = claimLimits,
): Promise<ClaimedRow[]> {
  const { rows } = (await db.execute(sql`
    WITH due AS (
      SELECT r.id, j.user_id, r.position,
             row_number() OVER (PARTITION BY j.user_id ORDER BY r.position) AS n,
             dense_rank() OVER (
               ORDER BY u.import_served_at NULLS FIRST, j.created_at, j.user_id
             ) AS who
      FROM import_rows r
      JOIN import_jobs j ON j.id = r.job_id
      JOIN users u ON u.id = j.user_id AND u.deleted_at IS NULL AND ${alertsAllowedSql("u")}
      WHERE r.state = 'pending' AND r.retry_at <= now()
        AND j.id = (
          SELECT j2.id FROM import_jobs j2
          WHERE j2.user_id = j.user_id
            AND EXISTS (
              SELECT 1 FROM import_rows p
              WHERE p.job_id = j2.id AND p.state = 'pending' AND p.retry_at <= now()
            )
          ORDER BY j2.created_at, j2.id
          LIMIT 1
        )
    ),
    mine AS (
      SELECT id, who, n FROM due WHERE who <= ${limits.peoplePerRun}::int
    ),
    picked AS (
      -- Equal parts: the rows of a run divided by the people who wait, rounded down so the parts
      -- never add up to more than a run, and at least one each.
      SELECT id FROM mine
      WHERE n <= greatest(1, ${limits.rowsPerRun}::int / greatest(1, (SELECT count(DISTINCT who) FROM mine))::int)
    ),
    claimed AS (
      UPDATE import_rows SET retry_at = now() + interval '15 minutes'
      WHERE id IN (SELECT id FROM picked) AND state = 'pending' AND retry_at <= now()
      RETURNING id, job_id, position, title, entry, attempts
    ),
    served AS (
      UPDATE users SET import_served_at = now()
      WHERE id IN (
        SELECT sj.user_id FROM claimed sc JOIN import_jobs sj ON sj.id = sc.job_id
      )
      RETURNING 1
    )
    SELECT c.id, c.job_id, j.user_id, c.position, c.title, c.entry, c.attempts,
           j.replace, j.keep_visibility, j.locale
    FROM claimed c JOIN import_jobs j ON j.id = c.job_id
    ORDER BY j.created_at, j.user_id, c.position
  `)) as RawRows;
  return rows.map((row) => ({
    id: String(row.id),
    jobId: String(row.job_id),
    userId: String(row.user_id),
    position: Number(row.position),
    title: String(row.title),
    entry: row.entry,
    attempts: Number(row.attempts),
    replace: row.replace === true,
    keepVisibility: row.keep_visibility === true,
    locale: row.locale === "en" ? "en" : "es",
  }));
}

/** What a run did with the titles it took, written back in one statement. */
type RunOutcome = {
  /** Written to the library: the row goes, the counters of the job grow. */
  done: readonly string[];
  /** Left out for good, with the reason. */
  skipped: readonly { id: string; reason: QueueSkipReason }[];
  /**
   * The provider did not answer: try again in the next hourly run, and after the last try list it as
   * failed. The wait is 50 minutes, not 60: a row written a few seconds into a run would not be due
   * yet when the next one claims, and would wait two hours (SAG-331).
   */
  retry: readonly string[];
  /**
   * Never asked for (the run had no time left, or our own pace or circuit stopped the call before it
   * was sent): due again at once, with no try counted (SAG-331).
   */
  released?: readonly string[];
  /** Added to the counters of each job. */
  counts: readonly {
    jobId: string;
    added: number;
    replaced: number;
    kept: number;
  }[];
};

/**
 * Writes back what a run did. When it resolves the last waiting title of a job, the same statement
 * marks the job finished and tells its owner, once: `dedupe_key` is the job, so a run that repeats
 * (a lease that ran out) adds nothing. The statement cannot see its own changes, so "nothing is
 * left waiting" is the waiting rows minus the ones this statement resolves.
 */
export async function finishImportRows(
  db: SqlExecutor,
  outcome: RunOutcome,
): Promise<void> {
  const released = outcome.released ?? [];
  if (
    outcome.done.length === 0 &&
    outcome.skipped.length === 0 &&
    outcome.retry.length === 0 &&
    released.length === 0 &&
    outcome.counts.length === 0
  ) {
    return;
  }
  await db.execute(sql`
    WITH removed AS (
      DELETE FROM import_rows
      WHERE id IN (
        SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(outcome.done)}::jsonb)
      )
      RETURNING id
    ),
    left_out AS (
      UPDATE import_rows r
      SET state = 'skipped', reason = x.reason, entry = NULL
      FROM jsonb_to_recordset(${JSON.stringify(outcome.skipped)}::jsonb) AS x(id uuid, reason text)
      WHERE r.id = x.id
      RETURNING r.id
    ),
    retried AS (
      UPDATE import_rows r
      SET attempts = r.attempts + 1,
          retry_at = now() + interval '50 minutes',
          state = CASE WHEN r.attempts + 1 >= ${maxAttempts}::int THEN 'skipped' ELSE r.state END,
          reason = CASE WHEN r.attempts + 1 >= ${maxAttempts}::int THEN 'failed' ELSE r.reason END,
          entry = CASE WHEN r.attempts + 1 >= ${maxAttempts}::int THEN NULL ELSE r.entry END
      WHERE r.id IN (
        SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(outcome.retry)}::jsonb)
      )
      RETURNING r.id, r.state
    ),
    -- A row given back stays waiting, so it never ends a job: only its lease is undone.
    given_back AS (
      UPDATE import_rows r
      SET retry_at = now()
      WHERE r.state = 'pending' AND r.id IN (
        SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(released)}::jsonb)
      )
      RETURNING r.id
    ),
    counts AS (
      SELECT x."jobId" AS job_id, x.added, x.replaced, x.kept
      FROM jsonb_to_recordset(${JSON.stringify(outcome.counts)}::jsonb)
        AS x("jobId" uuid, added int, replaced int, kept int)
    ),
    -- Rows that left the queue as written, and rows left out in this statement (told apart because
    -- the first are deleted and the second stay as problems). Both come from the statements above,
    -- so the rule of the last try lives only in \`retried\`.
    written AS (SELECT id FROM removed),
    newly_skipped AS (
      SELECT id FROM left_out
      UNION
      SELECT id FROM retried WHERE state = 'skipped'
    ),
    touched AS (
      SELECT DISTINCT r.job_id FROM import_rows r
      WHERE r.id IN (SELECT id FROM written UNION SELECT id FROM newly_skipped)
    ),
    ended AS (
      SELECT j.id AS job_id,
             (SELECT count(*) FROM import_rows s WHERE s.job_id = j.id AND s.state = 'skipped')::int
             + (SELECT count(*) FROM import_rows n
                WHERE n.job_id = j.id AND n.state = 'pending'
                  AND n.id IN (SELECT id FROM newly_skipped))::int AS problems
      FROM touched t JOIN import_jobs j ON j.id = t.job_id
      WHERE j.finished_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM import_rows p
          WHERE p.job_id = j.id AND p.state = 'pending'
            AND p.id NOT IN (SELECT id FROM written UNION SELECT id FROM newly_skipped)
        )
    ),
    counted AS (
      UPDATE import_jobs j
      SET added = j.added + coalesce(c.added, 0),
          replaced = j.replaced + coalesce(c.replaced, 0),
          kept = j.kept + coalesce(c.kept, 0),
          finished_at = CASE WHEN e.job_id IS NOT NULL THEN now() ELSE j.finished_at END
      FROM (SELECT job_id FROM touched UNION SELECT job_id FROM counts) t
        LEFT JOIN counts c ON c.job_id = t.job_id
        LEFT JOIN ended e ON e.job_id = t.job_id
      WHERE j.id = t.job_id
      RETURNING j.id, j.user_id, j.total, e.problems AS problems, (e.job_id IS NOT NULL) AS finishing
    ),
    told AS (
      INSERT INTO notifications (user_id, type, payload, dedupe_key)
      SELECT user_id, ${importFinishedType}::text,
             jsonb_build_object('jobId', id, 'imported', total - problems, 'problems', problems),
             'import:' || id::text
      FROM counted WHERE finishing
      ON CONFLICT (user_id, dedupe_key) DO NOTHING
      RETURNING 1
    )
    SELECT 1
  `);
}

/**
 * Nothing of these people is tried again before the next UTC day, because their budget of new
 * titles is spent. Their waiting titles are paused, not changed. A separate statement from
 * `finishImportRows`, so no row is touched twice by one statement.
 */
export async function pauseUntilTomorrow(
  db: SqlExecutor,
  userIds: readonly string[],
): Promise<void> {
  if (userIds.length === 0) return;
  await db.execute(sql`
    UPDATE import_rows r
    SET retry_at = (date_trunc('day', now() AT TIME ZONE 'utc') + interval '1 day') AT TIME ZONE 'utc'
    FROM import_jobs j
    WHERE j.id = r.job_id AND r.state = 'pending'
      AND j.user_id IN (
        SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(userIds)}::jsonb)
      )
  `);
}

/** Deletes the jobs made more than 30 days ago, and their rows with them. One statement. */
export async function pruneImportJobs(db: SqlExecutor): Promise<number> {
  const { rows } = (await db.execute(sql`
    WITH deleted AS (
      DELETE FROM import_jobs WHERE created_at < now() - interval '30 days' RETURNING 1
    )
    SELECT count(*)::int AS deleted FROM deleted
  `)) as RawRows;
  return Number(rows[0]?.deleted ?? 0);
}

type ImportProgress = {
  createdAt: Date;
  total: number;
  added: number;
  replaced: number;
  kept: number;
  /** Titles that still wait for their turn. */
  pending: number;
  /** Titles left out, and the first of them with the reason. */
  skippedCount: number;
  skipped: { title: string; reason: QueueSkipReason }[];
};

/** How many of the titles left out the page lists at a time; the others are on the next pages. */
export const skippedShown = 50;

/**
 * The latest import of a person: what was written, what waits and what went wrong. The titles left
 * out come a page at a time (`skippedShown` each), in the order of the file.
 */
export async function latestImportProgress(
  db: SqlExecutor,
  userId: string,
  page = 1,
): Promise<ImportProgress | null> {
  const offset = (Math.max(1, Math.floor(page) || 1) - 1) * skippedShown;
  const { rows } = (await db.execute(sql`
    SELECT j.created_at, j.total, j.added, j.replaced, j.kept,
           (SELECT count(*)::int FROM import_rows r
             WHERE r.job_id = j.id AND r.state = 'pending') AS pending,
           (SELECT count(*)::int FROM import_rows r
             WHERE r.job_id = j.id AND r.state = 'skipped') AS skipped_count,
           coalesce((
             SELECT jsonb_agg(jsonb_build_object('title', s.title, 'reason', s.reason)
                              ORDER BY s.position)
             FROM (
               SELECT title, reason, position FROM import_rows
               WHERE job_id = j.id AND state = 'skipped'
               ORDER BY position LIMIT ${skippedShown}::int OFFSET ${offset}::int
             ) s
           ), '[]'::jsonb) AS skipped
    FROM import_jobs j
    WHERE j.user_id = ${userId}::uuid
    ORDER BY j.created_at DESC, j.id DESC
    LIMIT 1
  `)) as RawRows;
  const row = rows[0];
  if (!row) return null;
  return {
    createdAt: new Date(String(row.created_at)),
    total: Number(row.total),
    added: Number(row.added),
    replaced: Number(row.replaced),
    kept: Number(row.kept),
    pending: Number(row.pending),
    skippedCount: Number(row.skipped_count),
    skipped: row.skipped as ImportProgress["skipped"],
  };
}
