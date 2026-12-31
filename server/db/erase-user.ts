import { sql, type SQL } from "drizzle-orm";

import { erasedUsernamePrefix } from "../account/profile-values";
import { hidingReason } from "../account/report-values";
import type { SqlExecutor } from "./clerk-sync";
import { followNoticeTypesSql } from "./notifications";
import { reportCreatedType } from "./reports";
import { likeReceivedType } from "../social/like-notice";

/**
 * Every table with a column that points at `users.id` and holds what the person made or
 * follows. `db/erase-user.integration.test.ts` reads the foreign keys of the real database and
 * fails when a table that cascades on a user is missing here, so a new table cannot forget it.
 * [table, column]
 */
export const erasedColumns: readonly (readonly [string, string])[] = [
  ["library_entries", "user_id"],
  ["custom_entries", "owner_id"],
  ["lists", "owner_id"],
  ["webhook_endpoints", "user_id"],
  ["notifications", "user_id"],
  ["follows", "follower_id"],
  ["follows", "followee_id"],
  ["blocks", "blocker_id"],
  ["blocks", "blocked_id"],
  ["mutes", "muter_id"],
  ["mutes", "muted_id"],
  ["follow_requests", "requester_id"],
  ["follow_requests", "target_id"],
  ["activity", "actor_id"],
  ["likes", "user_id"],
  ["reviews", "user_id"],
  ["saga_suggestions", "author_id"],
  ["contact_messages", "user_id"],
  ["import_jobs", "user_id"],
];

/**
 * The common table expressions that erase one account. They read `target`, a CTE the caller
 * defines with the `id` of the account to erase (or no row, when there is nothing to do).
 *
 * What goes: everything the person made or followed, the title of every custom entry (it is
 * text they wrote), and the profile. The username and the canonical email are replaced, so
 * both can be used again. What stays is the row itself, with its id, its Clerk id and the role,
 * marked as deleted: the Clerk id is what stops a late `user.updated` from bringing the
 * account back, and the id keeps the rows that point at it (a report, the audit log) valid.
 * None of that says who the person was. The new username takes the END of the id: a UUID v7
 * starts with the time in milliseconds, so two accounts made in the same millisecond shared the
 * start and the second erasure failed on the unique username.
 *
 * The alerts that administrators got about this person (SAG-177) go too, because they hold the
 * username. A row written before the id was stored is found by the username, which the statement
 * still reads as it was (every CTE sees the same snapshot). That fallback can take an alert about
 * somebody else who once had the same username (a rename); it only touches rows older than this
 * change, which the 30 day cleanup removes, and it deletes an alert, it never shows one (SAG-177).
 * The follow notices that name this person in other inboxes go as well (SAG-160), and their id
 * leaves the list of likers of every like notice (SAG-271): their likes go with the account, so
 * those notices stop counting them on their own. A person's own rows of `notifications` are
 * deleted by `erasedColumns`, never the rows this updates (nobody likes their own event).
 *
 * The reports about this person stay, with their reason, status and dates, so a pattern can still
 * be seen (SAG-235, ADR-085). What the reporter wrote and the address of the reported picture go:
 * the text is about somebody who is gone, and the picture is deleted with the account. A report of
 * minors keeps its text and address (only the address: its file goes with the account) and stays open,
 * because it may have to be kept for legal reasons (SAG-330 decides how long). Every other open
 * report is closed as resolved, with no moderator and no audit row (the erasure is not a moderator's act):
 * nothing is left to act on, and two open reports of the same reporter about two pictures would
 * otherwise both end with no address and break the unique index of open reports, which would
 * stop the whole erasure.
 *
 * It is one statement, and a statement is atomic: the account is erased whole or not at all.
 */
export function erasureCtes(clerkUpdatedAt: SQL): SQL {
  // An open report about the erased person that is not about minors (see above).
  const closesSql = sql`(reason <> ${hidingReason}::report_reason
    AND status IN ('open', 'reviewing') AND cancelled_at IS NULL)`;
  const deletes = erasedColumns.map(
    ([table, column], index) => sql`
      erase_${sql.raw(String(index))} AS (
        DELETE FROM ${sql.identifier(table)}
        WHERE ${sql.identifier(column)} IN (SELECT id FROM target)
      )`,
  );
  return sql`
    erase_report_alerts AS (
      DELETE FROM notifications
      WHERE type = ${reportCreatedType}
        AND (
          payload->>'targetId' IN (SELECT id::text FROM target)
          OR (
            payload->>'targetId' IS NULL
            AND payload->>'username' IN (
              SELECT username::text FROM users WHERE id IN (SELECT id FROM target)
            )
          )
        )
    ),
    erase_follow_notices AS (
      DELETE FROM notifications
      WHERE type IN (${followNoticeTypesSql})
        AND payload->>'actorId' IN (SELECT id::text FROM target)
    ),
    erase_like_notice_ids AS (
      UPDATE notifications
      SET payload = jsonb_set(
        payload, '{likerIds}', (payload->'likerIds') - (SELECT id::text FROM target)
      )
      WHERE type = ${likeReceivedType}
        AND payload->'likerIds' @> (SELECT jsonb_build_array(id::text) FROM target)
    ),
    erase_report_texts AS (
      UPDATE reports SET
        details = CASE WHEN reason = ${hidingReason}::report_reason THEN details END,
        picture_url = CASE WHEN reason = ${hidingReason}::report_reason THEN picture_url END,
        status = CASE WHEN ${closesSql} THEN 'resolved'::report_status ELSE status END,
        resolved_at = CASE WHEN ${closesSql} THEN now() ELSE resolved_at END,
        updated_at = now()
      WHERE target_id IN (SELECT id FROM target)
    ),
    erase_custom_titles AS (
      DELETE FROM media_items
      WHERE id IN (
        SELECT media_id FROM custom_entries WHERE owner_id IN (SELECT id FROM target)
      )
    ),
    ${sql.join(deletes, sql`,`)},
    written AS (
      UPDATE users SET
        deleted_at = now(),
        username = ${erasedUsernamePrefix}::text || right(replace(id::text, '-', ''), 12),
        email_canonical = 'deleted:' || id::text,
        username_changed_at = NULL,
        avatar_uploads_day = NULL,
        avatar_uploads_count = 0,
        title_fetches_day = NULL,
        title_fetches_count = 0,
        imports_day = NULL,
        imports_count = 0,
        import_busy_until = NULL,
        import_served_at = NULL,
        reviews_hour_start = NULL,
        reviews_hour_count = 0,
        reviews_imported_at = NULL,
        adult_content_at = NULL,
        display_name = NULL,
        avatar_url = NULL,
        hidden_avatar_url = NULL,
        picture_key = NULL,
        privacy_before_ban = NULL,
        has_own_picture = FALSE,
        bio = NULL,
        time_zone = NULL,
        privacy = 'private',
        clerk_updated_at = ${clerkUpdatedAt},
        updated_at = now()
      WHERE id IN (SELECT id FROM target)
      RETURNING 1
    )`;
}

/**
 * Erases the account of `clerkId` now, for the person who asked in their settings. The same
 * erasure runs when Clerk's `user.deleted` event arrives (see clerk-sync.ts); an account that is
 * already erased is left alone, so whichever comes second does nothing.
 * Returns true when this call erased it.
 */
export async function eraseAccount(
  db: SqlExecutor,
  clerkId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH target AS (
      SELECT id FROM users WHERE clerk_id = ${clerkId} AND deleted_at IS NULL
    ),
    ${erasureCtes(sql`now()`)}
    SELECT (SELECT count(*) FROM written)::int AS written
  `);
  return Number(rows[0]?.written ?? 0) > 0;
}
