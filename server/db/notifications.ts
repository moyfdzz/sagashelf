import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { asDate } from "./dates";
import { contactCreatedType } from "../account/contact-values";
import { followNoticeTypes } from "../social/follow-notice";
import { likeReceivedType, type LikeFacts } from "../social/like-notice";
import type { Locale } from "../providers/types";
import { blockedBetween, requesterCardShown } from "./person-visibility";
import { reportCreatedType } from "./reports";
import { adultShownSql, localizedTitleSql, sharedTitleSql } from "./titles";

/**
 * What the inbox of notifications reads and writes (SAG-102, ADR-030). The rows are written by
 * `announceNewEpisodes`; here a person only reads them and marks them. Every function is one
 * statement, and every one that is about a person's rows has the id of the person of the session in
 * its `WHERE`, so knowing the id of a notification is not enough to read or mark somebody else's.
 */

/** How many the page lists. Older ones are still kept (30 days) but not drawn. */
export const pageSize = 50;

/**
 * The count in the header stops here ("99+"), so counting is never a scan of a long table. The read
 * of the header (`findHeaderFacts`) counts up to this plus one.
 */
export const unreadCap = 99;

export type NotificationView = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
  /** The current username of the person a follow notice names (SAG-160), null for other types. */
  actorUsername: string | null;
  /** What a like notice speaks of, read now (SAG-271), null for other types. */
  like: LikeFacts | null;
};

/** The types of the follow notices as a SQL list, for an `IN (...)` (SAG-160). */
export const followNoticeTypesSql = sql.join(
  followNoticeTypes.map((type) => sql`${type}`),
  sql`, `,
);

/**
 * The other person of a follow notice (SAG-160, ADR-060) may still be shown to the owner: not
 * erased, no block either way, not hidden or banned (the same rule as a follow request,
 * `requesterCardShown`), and not muted by the owner ("do not show me what they do"). An old notice
 * hides when that changes and comes back if it changes back.
 */
const followActorShown = (n: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM users a
  WHERE a.id = (${n}.payload->>'actorId')::uuid
    AND a.deleted_at IS NULL
    AND ${requesterCardShown(sql`a.privacy`)}
    AND NOT ${blockedBetween(sql`${n}.user_id`, sql`a.id`)}
    AND NOT EXISTS (
      SELECT 1 FROM mutes m WHERE m.muter_id = ${n}.user_id AND m.muted_id = a.id
    )
)`;

/**
 * The likes of the event `ev` that count in a like notice of `owner` (SAG-271, ADR-061), as
 * `FROM ... WHERE ...` over `l` (the like) and `lu` (who gave it): not erased, no block either way
 * and not muted by the owner. Naming the person needs more (`requesterCardShown`: not Total privacy,
 * which also covers a ban); a person who may not be named is still counted.
 */
const countedLikes = (owner: SQL): SQL => sql`
  FROM likes l JOIN users lu ON lu.id = l.user_id
  WHERE l.activity_id = ev.id
    AND lu.deleted_at IS NULL
    AND NOT ${blockedBetween(owner, sql`lu.id`)}
    AND NOT EXISTS (SELECT 1 FROM mutes m WHERE m.muter_id = ${owner} AND m.muted_id = lu.id)`;

/**
 * The event `ev` (with its title `lm`) of the like notice `n` (SAG-271), as `FROM ... WHERE ...`:
 * still the owner's, its title may be shown to the owner (not a custom title, and an adult one only
 * with the owner's switch on), and for a review, not removed by a moderator. Read by
 * `likeNoticeShown` and by the inbox, so the page and the counts cannot disagree.
 */
const likedEventOf = (n: SQL): SQL => sql`
  FROM activity ev
  JOIN media_items lm ON lm.id = ev.media_id
  LEFT JOIN reviews rv ON rv.activity_id = ev.id
  WHERE ev.id = (${n}.payload->>'activityId')::uuid
    AND ev.actor_id = ${n}.user_id
    AND rv.removed_at IS NULL
    AND ${sharedTitleSql("lm")}
    AND ${adultShownSql("lm", sql`${n}.user_id`)}`;

/**
 * A like notice (SAG-271) is shown while its event may be (`likedEventOf`) and at least one like on
 * it counts (`countedLikes`). A like taken back, an erased account or a new mute can empty it; it
 * comes back if that changes back.
 */
const likeNoticeShown = (n: SQL): SQL => sql`EXISTS (
  SELECT 1 ${likedEventOf(n)}
    AND EXISTS (SELECT 1 ${countedLikes(sql`${n}.user_id`)})
)`;

/**
 * The notifications row `n` may be shown to its owner (SAG-177). The alert of a report holds the
 * username of the person reported, and a contact message alert points to the administration: both
 * are for administrators, and somebody who lost the role is not shown the old ones. A follow notice
 * is shown only while its other person may be (`followActorShown`, SAG-160), and a like notice
 * while one of its likes may be (`likeNoticeShown`, SAG-271). THE one place of this rule; the page,
 * the count, the header and the data export read it.
 */
export const readableByOwner = (n: SQL): SQL => sql`(
  (
    ${n}.type NOT IN (${reportCreatedType}, ${contactCreatedType})
    OR EXISTS (SELECT 1 FROM users o WHERE o.id = ${n}.user_id AND o.role = 'admin')
  )
  AND (
    ${n}.type NOT IN (${followNoticeTypesSql})
    OR ${followActorShown(n)}
  )
  AND (
    ${n}.type <> ${likeReceivedType}
    OR ${likeNoticeShown(n)}
  )
)`;

/**
 * The newest notifications of one person, unread or not. A like notice also reads its event, its
 * title in the language of the page, how many likes count and the newest liker who may be named.
 */
export async function listNotifications(
  db: SqlExecutor,
  userId: string,
  locale: Locale,
): Promise<NotificationView[]> {
  const owner = sql`${userId}::uuid`;
  const { rows } = await db.execute(sql`
    SELECT n.id, n.type, n.payload, n.created_at, n.read_at, a.username::text AS actor_username,
           lk.event_type, lk.event_payload, lk.media_id, lk.media_type, lk.media_title,
           lk.like_count, lk.liker_username
    FROM notifications n
    LEFT JOIN users a
      ON n.type IN (${followNoticeTypesSql})
      AND a.id = (n.payload->>'actorId')::uuid
    LEFT JOIN LATERAL (
      SELECT ev.type::text AS event_type, ev.payload AS event_payload, lm.id AS media_id,
             lm.type::text AS media_type, ${localizedTitleSql("lm", locale)} AS media_title,
             (SELECT count(*) ${countedLikes(owner)})::int AS like_count,
             (
               SELECT lu.username::text ${countedLikes(owner)}
                 AND ${requesterCardShown(sql`lu.privacy`)}
               ORDER BY l.created_at DESC, lu.id
               LIMIT 1
             ) AS liker_username
      ${likedEventOf(sql`n`)}
        AND n.type = ${likeReceivedType}
    ) lk ON true
    WHERE n.user_id = ${owner} AND ${readableByOwner(sql`n`)}
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT ${pageSize}::int
  `);
  return rows.map((row) => ({
    id: String(row.id),
    type: String(row.type),
    payload:
      row.payload && typeof row.payload === "object"
        ? (row.payload as Record<string, unknown>)
        : {},
    createdAt: asDate(row.created_at),
    readAt: row.read_at ? asDate(row.read_at) : null,
    actorUsername:
      typeof row.actor_username === "string" ? row.actor_username : null,
    like:
      typeof row.event_type === "string"
        ? {
            eventType: row.event_type,
            eventPayload:
              row.event_payload && typeof row.event_payload === "object"
                ? (row.event_payload as Record<string, unknown>)
                : {},
            mediaId: String(row.media_id),
            mediaType: String(row.media_type),
            mediaTitle: String(row.media_title),
            count: Number(row.like_count ?? 0),
            username:
              typeof row.liker_username === "string"
                ? row.liker_username
                : null,
          }
        : null,
  }));
}

/** The number of unread notifications of one person (no cap: the page has its own list). */
export async function countUnread(
  db: SqlExecutor,
  userId: string,
): Promise<number> {
  const { rows } = await db.execute(sql`
    SELECT count(*)::int AS unread
    FROM notifications n
    WHERE n.user_id = ${userId}::uuid AND n.read_at IS NULL AND ${readableByOwner(sql`n`)}
  `);
  return Number(rows[0]?.unread ?? 0);
}

/**
 * Marks one notification as read. Marking one that is already read changes nothing (the first
 * time it was read stays), and it is not an error. Returns false when the person has no such
 * notification, which is also what somebody else's id gets.
 */
export async function markRead(
  db: SqlExecutor,
  userId: string,
  id: string,
  now: Date = new Date(),
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH marked AS (
      UPDATE notifications SET read_at = ${now.toISOString()}::timestamptz
      WHERE id = ${id}::uuid AND user_id = ${userId}::uuid AND read_at IS NULL
      RETURNING id
    )
    SELECT EXISTS (
      SELECT 1 FROM notifications WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
    ) AS found
  `);
  return rows[0]?.found === true;
}

/**
 * Marks everything unread of one person as read. Returns how many it marked. Only what the page
 * shows: a hidden follow notice (SAG-160) stays unread, so it comes back as new.
 */
export async function markAllRead(
  db: SqlExecutor,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const { rows } = await db.execute(sql`
    WITH marked AS (
      UPDATE notifications SET read_at = ${now.toISOString()}::timestamptz
      WHERE user_id = ${userId}::uuid AND read_at IS NULL
        AND ${readableByOwner(sql`notifications`)}
      RETURNING id
    )
    SELECT count(*)::int AS marked FROM marked
  `);
  return Number(rows[0]?.marked ?? 0);
}
