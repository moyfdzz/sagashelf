import { sql, type SQL } from "drizzle-orm";

import { hidingReason } from "../account/report-values";
import type { ClerkPictureChange } from "./avatar";
import type { SqlExecutor } from "./clerk-sync";
import { holdUploadsSql } from "./picture-uploads";
import { spoilerAskWaitingSql } from "./reviews";
import { sharedTitleSql } from "./titles";

/** How many rows each list of the panel shows. The oldest report comes first, minors before all. */
export const queuePageSize = 50;

/**
 * From this score up, a picture that was allowed is listed for a look, since the service refuses at
 * 0.5 (ADR-037). Like that limit, it was not measured with real pictures.
 */
const nearLimitFromScore = 0.3;

/** The reported review, as the reviewer reads it (ADR-057). Null when it was deleted since. */
type QueueReview = {
  body: string;
  spoiler: boolean;
  /** When the author was asked to mark it as a spoiler, while that ask waits; null otherwise. */
  spoilerRequestedAt: Date | null;
  /** Already removed: a report that arrived while it was being removed (ADR-057). */
  removed: boolean;
  media: { id: string; type: string; title: string };
};

type QueueReport = {
  id: string;
  kind: "picture" | "user" | "review";
  reason: string;
  details: string | null;
  createdAt: Date;
  username: string;
  /** The picture at the time of the report, for a report of a picture. */
  pictureUrl: string | null;
  /** The picture is out of sight now, so only an administrator can bring it back. */
  hidden: boolean;
  /** The reported picture is still the person's picture. A newer one cannot be judged by this report. */
  current: boolean;
  /** A reviewer must ask to see it. */
  sensitive: boolean;
  /** What was already done to the account (ADR-040). */
  account: "active" | "suspended" | "banned";
  /** An administrator, or the one asking: nothing is done to the person from the panel. */
  protected: boolean;
  /** For a report of a review: the review, or null when it is gone. Undefined for other kinds. */
  review?: QueueReview | null;
};

const asKind = (value: unknown): QueueReport["kind"] =>
  value === "picture" || value === "review" ? value : "user";

/**
 * The reports nobody has answered, with what the reviewer needs. Never who reported. `actorId` is
 * the administrator of the session, whose own reports cannot be acted on.
 */
export async function listOpenReports(
  db: SqlExecutor,
  actorId: string,
): Promise<QueueReport[]> {
  const { rows } = await db.execute(sql`
    SELECT r.id, r.target_type::text AS kind, r.reason::text AS reason, r.details,
           r.created_at, u.username::text AS username, r.picture_url,
           (r.target_type = 'picture' AND u.hidden_avatar_url = r.picture_url) AS hidden,
           (r.target_type = 'picture'
             AND (u.avatar_url = r.picture_url OR u.hidden_avatar_url = r.picture_url)) AS current,
           u.moderation_status AS account,
           (u.role = 'admin' OR u.id = ${actorId}::uuid) AS protected,
           rv.id AS review_id, rv.body AS review_body, rv.spoiler AS review_spoiler,
           CASE WHEN ${spoilerAskWaitingSql("rv")} THEN rv.spoiler_requested_at END
             AS spoiler_requested_at,
           rv.removed_at IS NOT NULL AS review_removed, m.id AS media_id, m.type::text AS media_type,
           m.title AS media_title
    FROM reports r
    JOIN users u ON u.id = r.target_id
    LEFT JOIN reviews rv ON rv.id = r.review_id AND rv.user_id = r.target_id
    -- A title a person made for themselves is never reviewed in public, so it is never here.
    LEFT JOIN media_items m ON m.id = rv.media_id AND ${sharedTitleSql("m")}
    WHERE r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
      AND r.target_type IN ('picture', 'user', 'review')
    ORDER BY (r.reason = ${hidingReason}::report_reason) DESC, r.created_at ASC
    LIMIT ${queuePageSize}::int
  `);
  return rows.map((row) => ({
    id: String(row.id),
    kind: asKind(row.kind),
    reason: String(row.reason),
    details: row.details === null ? null : String(row.details),
    createdAt: new Date(String(row.created_at)),
    username: String(row.username),
    pictureUrl: row.picture_url === null ? null : String(row.picture_url),
    hidden: row.hidden === true,
    current: row.current === true,
    sensitive: row.reason === hidingReason,
    account:
      row.account === "suspended" || row.account === "banned"
        ? row.account
        : "active",
    protected: row.protected === true,
    ...(row.kind === "review" ? { review: queueReview(row) } : {}),
  }));
}

function queueReview(row: Record<string, unknown>): QueueReview | null {
  if (row.review_id === null || row.review_id === undefined) return null;
  if (row.media_id === null || row.media_id === undefined) return null;
  return {
    body: String(row.review_body),
    spoiler: row.review_spoiler === true,
    spoilerRequestedAt:
      row.spoiler_requested_at === null
        ? null
        : new Date(String(row.spoiler_requested_at)),
    removed: row.review_removed === true,
    media: {
      id: String(row.media_id),
      type: String(row.media_type),
      title: String(row.media_title),
    },
  };
}

type SuspiciousUpload = {
  id: string;
  username: string;
  result: "allowed" | "rejected";
  /** The highest score of the service. */
  score: number;
  createdAt: Date;
};

/**
 * The tries that the service refused, and the ones it allowed with a score close to the limit. The
 * file itself was never kept, so there is nothing to look at: this tells who tried and how often.
 */
export async function listSuspiciousUploads(
  db: SqlExecutor,
): Promise<SuspiciousUpload[]> {
  const { rows } = await db.execute(sql`
    SELECT p.id, u.username::text AS username, p.result, p.created_at,
           COALESCE((SELECT max(s.value::float8) FROM jsonb_each_text(p.scores) AS s), 0) AS score
    FROM picture_uploads p
    JOIN users u ON u.id = p.user_id
    WHERE p.result = 'rejected'
       OR (p.result = 'allowed'
           AND COALESCE((SELECT max(s.value::float8) FROM jsonb_each_text(p.scores) AS s), 0)
               >= ${nearLimitFromScore}::float8)
    ORDER BY p.created_at DESC
    LIMIT ${queuePageSize}::int
  `);
  return rows.map((row) => ({
    id: String(row.id),
    username: String(row.username),
    result: row.result === "rejected" ? "rejected" : "allowed",
    score: Number(row.score),
    createdAt: new Date(String(row.created_at)),
  }));
}

type ReportToAnswer = {
  id: string;
  clerkId: string;
  /** The reported picture is still the person's, hidden or not. */
  current: boolean;
  /** The address that was reported: a file of R2 or a picture of Clerk (SAG-329). */
  pictureUrl: string | null;
};

/** What an action needs to know about an open report of a picture, or null for anything else. */
export async function findPictureReport(
  db: SqlExecutor,
  id: string,
): Promise<ReportToAnswer | null> {
  const { rows } = await db.execute(sql`
    SELECT r.id, u.clerk_id,
           (u.avatar_url = r.picture_url OR u.hidden_avatar_url = r.picture_url) AS current,
           r.picture_url
    FROM reports r
    JOIN users u ON u.id = r.target_id
    WHERE r.id = ${id}::uuid AND r.target_type = 'picture'
      AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
      AND u.deleted_at IS NULL
  `);
  const row = rows[0];
  return row
    ? {
        id: String(row.id),
        clerkId: String(row.clerk_id),
        current: row.current === true,
        pictureUrl:
          typeof row.picture_url === "string" ? row.picture_url : null,
      }
    : null;
}

/**
 * Says no problem was found. A report of a picture that is hidden cannot be dismissed, since the
 * picture would stay hidden with nobody looking: it is restored or removed. Every action here is one
 * statement that changes the report and writes the audit entry together, with the administrator of
 * the session. Returns false when nothing changed (answered already, or not allowed).
 */
export async function dismissReport(
  db: SqlExecutor,
  actorId: string,
  id: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH done AS (
      UPDATE reports r SET status = 'dismissed', resolved_by = ${actorId}::uuid,
                           resolved_at = now(), updated_at = now()
      FROM users u
      WHERE r.id = ${id}::uuid AND u.id = r.target_id
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND (r.target_type <> 'picture' OR u.hidden_avatar_url IS DISTINCT FROM r.picture_url)
      RETURNING r.id, r.target_type::text AS kind, r.reason::text AS reason
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'report.dismissed', 'report', id,
             jsonb_build_object('kind', kind, 'reason', reason)
      FROM done
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM done)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}

/**
 * Shows a hidden picture again and closes the reports about it as dismissed. The picture is only
 * brought back while the person has no other one, so a newer picture is never replaced.
 */
export async function restorePicture(
  db: SqlExecutor,
  actorId: string,
  id: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH rep AS (
      SELECT r.id, r.target_id, r.picture_url
      FROM reports r
      JOIN users u ON u.id = r.target_id
      WHERE r.id = ${id}::uuid AND r.target_type = 'picture'
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND u.hidden_avatar_url = r.picture_url
    ),
    restored AS (
      UPDATE users SET
        avatar_url = CASE WHEN avatar_url IS NULL THEN hidden_avatar_url ELSE avatar_url END,
        hidden_avatar_url = NULL,
        updated_at = now()
      WHERE id IN (SELECT target_id FROM rep)
      RETURNING id
    ),
    closed AS (
      UPDATE reports r SET status = 'dismissed', resolved_by = ${actorId}::uuid,
                           resolved_at = now(), updated_at = now()
      WHERE r.target_type = 'picture'
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND (r.target_id, r.picture_url) IN (SELECT target_id, picture_url FROM rep)
      RETURNING r.id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'picture.restored', 'user', target_id,
             jsonb_build_object('reportId', id::text, 'reports', (SELECT count(*) FROM closed))
      FROM rep
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM restored)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}

/**
 * Written when the reported picture is removed: deleted in Clerk, and the person has the generated
 * image now; or a file of R2 (`storedKey`, SAG-329, deleted after this), and if the person still has
 * it they get the picture Clerk has again. Only the reported picture is touched: a newer upload stays,
 * and a hidden address that is another picture stays hidden. The reports about this picture are
 * closed as resolved. It follows `applyAvatar`: an event of Clerk newer than this one is not
 * overwritten. Removing a picture that a report of minors is about confirms that case, from any of
 * its reports: the records of the account's uploads are held for a year (SAG-330, ADR-086), in
 * the same statement.
 */
export async function recordPictureRemoved(
  db: SqlExecutor,
  actorId: string,
  id: string,
  change: ClerkPictureChange,
  storedKey: string | null,
): Promise<boolean> {
  const at = change.updatedAt.toISOString();
  // The person still has the file removed; or, for a picture of Clerk, has no file of R2 and
  // Clerk's time decides.
  const replaces = sql`(picture_key = ${storedKey}::text
                        OR (${storedKey}::text IS NULL AND picture_key IS NULL
                            AND clerk_updated_at <= ${at}::timestamptz))`;
  // What Clerk gives must not show a picture that another report hid.
  const shown = sql`CASE WHEN hidden_avatar_url IS NOT DISTINCT FROM ${change.avatarUrl}
                         THEN NULL ELSE ${change.avatarUrl} END`;
  const { rows } = await db.execute(sql`
    WITH rep AS (
      SELECT r.id, r.target_id, r.picture_url
      FROM reports r
      WHERE r.id = ${id}::uuid AND r.target_type = 'picture'
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
    ),
    changed AS (
      UPDATE users SET
        avatar_url = CASE WHEN ${replaces} THEN ${shown} ELSE avatar_url END,
        has_own_picture = CASE WHEN ${replaces}
                               THEN ${change.hasOwnPicture ? sql`TRUE` : sql`FALSE`}
                               ELSE has_own_picture END,
        picture_key = CASE WHEN picture_key = ${storedKey}::text
                           THEN NULL ELSE picture_key END,
        hidden_avatar_url = CASE WHEN hidden_avatar_url = (SELECT picture_url FROM rep)
                                 THEN NULL ELSE hidden_avatar_url END,
        clerk_updated_at = GREATEST(clerk_updated_at, ${at}::timestamptz),
        updated_at = now()
      WHERE id IN (SELECT target_id FROM rep)
      RETURNING id
    ),
    closed AS (
      UPDATE reports r SET status = 'resolved', resolved_by = ${actorId}::uuid,
                           resolved_at = now(), updated_at = now()
      WHERE r.target_type = 'picture'
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND (r.target_id, r.picture_url) IN (SELECT target_id, picture_url FROM rep)
      RETURNING r.id, r.reason = ${hidingReason}::report_reason AS minors
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'picture.removed', 'user', target_id,
             jsonb_build_object('reportId', id::text, 'reports', (SELECT count(*) FROM closed))
      FROM rep
      RETURNING 1
    ),
    ${heldCtes(
      actorId,
      // Any report of minors this closes, not only the one clicked.
      sql`SELECT id, target_id FROM rep WHERE EXISTS (SELECT 1 FROM closed WHERE minors)`,
    )}
    SELECT (SELECT count(*) FROM changed)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}

/**
 * Two CTEs, `held` and `held_logged`, that hold the upload records of the person of the report
 * that `report` selects (its `id` and `target_id`, at most one row) and write who did it, with how
 * many records were held. Nothing is written when `report` selects nothing.
 */
function heldCtes(actorId: string, report: SQL): SQL {
  return sql`
    held_report AS (${report}),
    held AS (${holdUploadsSql(sql`SELECT target_id FROM held_report`)}),
    held_logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'uploads.held', 'user', target_id,
             jsonb_build_object('reportId', id::text, 'uploads', (SELECT count(*) FROM held),
                                'heldUntil', (SELECT max(held_until) FROM held))
      FROM held_report
      RETURNING 1
    )`;
}

/**
 * Confirms a report of minors whose picture can no longer be removed here: the account was erased,
 * or the person has another picture since (SAG-330, ADR-086). Every open report about that picture
 * is closed as resolved, as a removal closes them, and the records of the account's uploads are
 * held for a year. A picture that is still the person's is confirmed by removing it, so it is
 * refused here (the test of `current` in `listOpenReports`, so the panel offers exactly this), and
 * so is any other reason. The hold follows the reports this statement closed: a second click finds
 * them closed and writes nothing.
 */
export async function confirmCase(
  db: SqlExecutor,
  actorId: string,
  id: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH rep AS (
      SELECT r.id, r.target_id, r.picture_url
      FROM reports r
      JOIN users u ON u.id = r.target_id
      WHERE r.id = ${id}::uuid AND r.target_type = 'picture'
        AND r.reason = ${hidingReason}::report_reason
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND NOT COALESCE(u.avatar_url = r.picture_url OR u.hidden_avatar_url = r.picture_url, FALSE)
    ),
    closed AS (
      UPDATE reports r SET status = 'resolved', resolved_by = ${actorId}::uuid,
                           resolved_at = now(), updated_at = now()
      FROM rep
      WHERE r.target_type = 'picture'
        AND r.status IN ('open', 'reviewing') AND r.cancelled_at IS NULL
        AND r.target_id = rep.target_id
        AND (r.id = rep.id OR r.picture_url = rep.picture_url)
      RETURNING r.id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'report.confirmed', 'report', id,
             jsonb_build_object('kind', 'picture', 'reason', ${hidingReason}::text,
                                'reports', (SELECT count(*) FROM closed))
      FROM rep
      WHERE EXISTS (SELECT 1 FROM closed)
      RETURNING 1
    ),
    ${heldCtes(actorId, sql`SELECT id, target_id FROM rep WHERE EXISTS (SELECT 1 FROM closed)`)}
    SELECT (SELECT count(*) FROM closed WHERE id = ${id}::uuid)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}
