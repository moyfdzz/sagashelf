import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import type { ProfileDb } from "./profile";
import { text } from "./person";
import { blockedBetween, followsSql, levelAllowed } from "./person-visibility";
import {
  reviewHeldSql,
  reviewLevelSql,
  reviewShown,
  reviewsFrom,
} from "./reviews";
import { adultShownSql, localizedTitleSql, sharedTitleSql } from "./titles";
import type { ActivityKind } from "../library/activity";
import type { Locale } from "../providers/types";
import { reviewExcerptLength } from "../reviews/rules";
import { canView, type Level } from "../social/can-view";
import { likeReceivedType } from "../social/like-notice";

/**
 * The activity feed of `/social` and its likes (SAG-22, ADR-055). The feed has two tabs (SAG-272,
 * ADR-062): the events of the people the viewer follows and the viewer's own, and the events of
 * everyone that a stranger may see, newest first. A like is allowed on exactly the events either
 * tab would show to that person. Both read through ONE fragment, `shownEvents`, so the page and the
 * like can never disagree about who may see what.
 *
 * Every event is read **through the current library entry of its title and the current profile**
 * of its author (ADR-054): the level stored in the event is only the most it may ever show, the
 * strictest of the three decides, and an event whose entry is gone (a race left it after the title
 * was removed) has nothing to join and never shows.
 */

/**
 * The kinds of event the feed shows; `list_created` has no writer yet (ADR-054). `reviewed` is
 * written with a review (ADR-053) and read through it.
 */
export const feedKinds = [
  "started",
  "progressed",
  "completed",
  "dropped",
  "rated",
  "reviewed",
] as const satisfies readonly (ActivityKind | "reviewed")[];

/** How many events one page of the feed shows. */
export const feedPageSize = 20;

/**
 * The two tabs of the feed (SAG-272, ADR-062): `following` is the people the viewer follows and
 * their own events, `everyone` is the community, only what a stranger may see. `following` is the
 * first in the list because it is the tab of an address without `?tab=`.
 */
export const feedTabs = ["following", "everyone"] as const;
export type FeedTab = (typeof feedTabs)[number];

/** The tab of the address (`?tab=`), or `following` when it is missing or not one we wrote. */
export function parseFeedTab(value: string | null): FeedTab {
  return value === "everyone" ? "everyone" : "following";
}

/**
 * Where the next page starts: the time of the last event shown, in microseconds since 1970 (the
 * precision Postgres keeps, so no event is repeated or skipped because of rounding), and its id.
 */
export type FeedCursor = { micros: string; id: string };

const cursorPattern =
  /^(\d{1,17})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The cursor of the address (`?before=`), or null when it is missing or not one we wrote. */
export function parseFeedCursor(value: string | null): FeedCursor | null {
  const match = value === null ? null : cursorPattern.exec(value);
  if (!match?.[1] || !match[2]) return null;
  return { micros: match[1], id: match[2] };
}

export const formatFeedCursor = (cursor: FeedCursor) =>
  `${cursor.micros}_${cursor.id}`;

export type FeedEvent = {
  id: string;
  type: (typeof feedKinds)[number];
  payload: Record<string, unknown>;
  createdAt: Date;
  /** The strictest of the event, the entry and the profile: who may see it right now. */
  level: Level;
  /** The viewer wrote it: their own events show the likes but cannot be liked. */
  mine: boolean;
  actor: {
    username: string;
    displayName: string | null;
    avatarUrl: string | null;
  };
  media: { id: string; type: string; title: string; imageUrl: string | null };
  likes: number;
  liked: boolean;
  /**
   * The review of a `reviewed` event: its id (to report it), the start of its text (a little more
   * than the excerpt, so the page can cut it at a word), whether there is more, its spoiler mark,
   * and whether a moderator removed it (only its author is shown it then, ADR-057).
   */
  review: {
    id: string;
    start: string;
    more: boolean;
    spoiler: boolean;
    removed: boolean;
  } | null;
};

export type FeedPage = { events: FeedEvent[]; next: FeedCursor | null };

// The level that decides: the strictest of the event, the entry and the profile. `privacy_level`
// is declared public, friends, private, so GREATEST is the strictest (ADR-054). A review has a
// level of its own, independent of the entry (ADR-053), so its event shows at the review's level.
const levelNow = sql`(CASE WHEN a.type = 'reviewed' THEN ${reviewLevelSql}
  ELSE GREATEST(a.visibility, le.visibility, u.privacy) END)`;

/**
 * The event `a` was written by an import of reviews (SAG-270, ADR-063): it carries the likes of its
 * review, which the title page shows, but the feed never shows it, so an import does not fill the
 * feed of the people who follow its author. `importedPayload` is what the import writes.
 */
export const importedPayload = { imported: true } as const;
const importedEventSql = sql`coalesce((a.payload->>'imported')::boolean, false)`;

/** Who wrote the events of a tab, and the rule of who may see them, as two pieces of `WHERE`. */
const tabRules = (
  viewerId: string,
  tab: FeedTab,
): { authors: SQL; seen: SQL } => {
  const viewer = sql`${viewerId}::uuid`;
  const notMutedOrBlocked = sql`
    NOT EXISTS (
      SELECT 1 FROM mutes mu WHERE mu.muter_id = ${viewer} AND mu.muted_id = a.actor_id
    )
    AND NOT ${blockedBetween(viewer, sql`a.actor_id`)}`;
  if (tab === "everyone") {
    return {
      // Anybody whose account is a day old (ADR-053, the same hold as reviews). `a.visibility` is
      // the most the event may ever show, so only a public one can be public now: the condition is
      // written out so the partial index `activity_public_feed_idx` reads the newest of the site.
      authors: sql`a.visibility = 'public' AND NOT ${reviewHeldSql}`,
      // What a stranger may see, the viewer's own events too (ADR-062): the tab shows exactly what
      // the community sees.
      seen: sql`${notMutedOrBlocked}
        AND ${levelAllowed(levelNow, (level) => canView("stranger", level))}`,
    };
  }
  return {
    // Only the viewer and the people they follow: written as a list of authors, so the index of
    // each author's events is used instead of reading the activity of the whole site.
    authors: sql`a.actor_id IN (
      SELECT ${viewer} UNION ALL SELECT fl.followee_id FROM follows fl WHERE fl.follower_id = ${viewer}
    )`,
    seen: sql`(
      a.actor_id = ${viewer}
      OR (
        ${notMutedOrBlocked}
        AND (
          ${levelAllowed(levelNow, (level) => canView("follower", level))}
          OR (
            ${followsSql(sql`a.actor_id`, viewer)}
            AND ${levelAllowed(levelNow, (level) => canView("friend", level))}
          )
        )
      )
    )`,
  };
};

/**
 * The events the viewer may see in a tab, as `FROM ... WHERE ...` over the aliases `a` (the event),
 * `u` (its author), `le` (the current entry of its title) and `m` (the title).
 *
 * - `following`: their own, whatever the level; or of somebody they follow, not muted, with no block
 *   either way, that `canView` allows for a follower, or for a friend when the author follows them
 *   back.
 * - `everyone` (SAG-272): of anybody whose account is a day old, not muted, with no block either
 *   way, that `canView` allows for a stranger, the viewer's own included only on those terms.
 *
 * Erased authors, titles a person made for themselves, adult titles the viewer has not turned on
 * (SAG-70), events written by an import (SAG-270) and kinds the feed does not show are left out of
 * both. A `reviewed` event is read through
 * its review (`r`): with no review it never shows, and to others only while the review was not
 * removed and the author's account is a day old (ADR-053); in `everyone` its author is one of the
 * others.
 */
const shownEvents = (viewerId: string, tab: FeedTab): SQL => {
  const viewer = sql`${viewerId}::uuid`;
  const { authors, seen } = tabRules(viewerId, tab);
  const ownReviewShown =
    tab === "following" ? sql`a.actor_id = ${viewer} OR` : sql``;
  return sql`
    FROM activity a
    JOIN users u ON u.id = a.actor_id
    JOIN library_entries le ON le.user_id = a.actor_id AND le.media_id = a.media_id
    JOIN media_items m ON m.id = a.media_id
    LEFT JOIN reviews r ON r.activity_id = a.id
    WHERE u.deleted_at IS NULL
      AND NOT ${importedEventSql}
      AND (
        a.type <> 'reviewed'
        OR (
          r.id IS NOT NULL
          AND (${ownReviewShown} (r.removed_at IS NULL AND NOT ${reviewHeldSql}))
        )
      )
      AND ${authors}
      AND ${sharedTitleSql("m")}
      AND ${adultShownSql("m", viewerId)}
      AND a.type::text IN (${sql.join(
        feedKinds.map((kind) => sql`${kind}`),
        sql`, `,
      )})
      AND ${seen}`;
};

const isFeedKind = (value: string): value is FeedEvent["type"] =>
  (feedKinds as readonly string[]).includes(value);

// The feed reads only the start of a review: a little more than the excerpt, so it can be cut at a
// word, and never the whole text of ten reviews on one page.
const reviewStartLength = reviewExcerptLength + 40;

/**
 * The events the viewer may like, as `SELECT id, title`: every event either tab of the feed shows
 * them (SAG-272), and the event of every review the title page shows them (ADR-056), so the like of
 * a review is one count wherever it is given. The viewer's own are in it; a writer leaves them out.
 */
const likeableEvents = (viewerId: string): SQL => sql`
  SELECT a.id, m.title, a.actor_id ${shownEvents(viewerId, "following")}
  UNION
  SELECT a.id, m.title, a.actor_id ${shownEvents(viewerId, "everyone")}
  UNION
  SELECT r.activity_id, m.title, r.user_id ${reviewsFrom}
  WHERE r.activity_id IS NOT NULL AND ${reviewShown(viewerId)}`;

/**
 * One page of a tab of the feed of the viewer, newest first. `before` is the cursor of the page
 * before, or null for the newest. An event of today moves up when it is updated (ADR-054), so a page
 * read later can repeat or miss one of those: each page is read on its own, which is fine here.
 */
export async function readFeed(
  db: SqlExecutor,
  viewerId: string,
  locale: Locale,
  tab: FeedTab,
  before: FeedCursor | null,
): Promise<FeedPage> {
  // Postgres turns the comparison of the pair into a condition of the index on `created_at`, so a
  // later page of "everyone" starts reading `activity_public_feed_idx` at the cursor.
  const after = before
    ? sql`AND (a.created_at, a.id) < ('epoch'::timestamptz + ${before.micros}::bigint * interval '1 microsecond', ${before.id}::uuid)`
    : sql``;
  const { rows } = await db.execute(sql`
    SELECT a.id, a.type::text AS type, a.payload, a.created_at,
           (extract(epoch FROM a.created_at) * 1000000)::bigint::text AS micros,
           ${levelNow}::text AS level, a.actor_id = ${viewerId}::uuid AS mine,
           u.username, u.display_name, u.avatar_url,
           m.id AS media_id, m.type::text AS media_type,
           ${localizedTitleSql("m", locale)} AS title, m.image_url,
           (SELECT count(*) FROM likes l WHERE l.activity_id = a.id)::int AS likes,
           EXISTS (
             SELECT 1 FROM likes l WHERE l.activity_id = a.id AND l.user_id = ${viewerId}::uuid
           ) AS liked,
           left(r.body, ${reviewStartLength}) AS review_start,
           char_length(r.body) > ${reviewStartLength} AS review_more, r.spoiler,
           r.id AS review_id, r.removed_at IS NOT NULL AS review_removed
    ${shownEvents(viewerId, tab)}
    ${after}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${feedPageSize + 1}
  `);

  const events = rows.slice(0, feedPageSize).flatMap((row): FeedEvent[] => {
    const type = String(row.type);
    if (!isFeedKind(type)) return [];
    return [
      {
        id: String(row.id),
        type,
        payload: (row.payload ?? {}) as Record<string, unknown>,
        createdAt: new Date(row.created_at as string | Date),
        level: String(row.level) as Level,
        mine: row.mine === true,
        actor: {
          username: String(row.username),
          displayName: text(row.display_name),
          avatarUrl: text(row.avatar_url),
        },
        media: {
          id: String(row.media_id),
          type: String(row.media_type),
          title: String(row.title),
          imageUrl: text(row.image_url),
        },
        likes: Number(row.likes),
        liked: row.liked === true,
        review:
          row.review_start === null || row.review_start === undefined
            ? null
            : {
                id: String(row.review_id),
                start: String(row.review_start),
                more: row.review_more === true,
                spoiler: row.spoiler === true,
                removed: row.review_removed === true,
              },
      },
    ];
  });

  const last = rows[feedPageSize - 1];
  const next =
    rows.length > feedPageSize && last
      ? { micros: String(last.micros), id: String(last.id) }
      : null;
  return { events, next };
}

/**
 * Likes an event (`liked` true) or takes the like back, as the person of the session, and answers
 * how many likes the event has now. Both are idempotent. A like is only written on an event the
 * feed or a title page shows to that person (`likeableEvents`) and not on their own; the answer is
 * null when they may not see the
 * event (it is gone, hidden or never theirs to see), the same whatever the reason. Taking a like
 * back always deletes it and always answers, even when the event can no longer be seen; then the
 * count is null, so a hidden event never tells how many likes it has. A like also writes or moves
 * the notice of the author (SAG-271), in the same statement; taking it back leaves the notice,
 * which reads its likes when it is drawn.
 */
export async function setLike(
  db: SqlExecutor,
  viewerId: string,
  activityId: string,
  liked: boolean,
): Promise<{ likes: number | null } | null> {
  const viewer = sql`${viewerId}::uuid`;
  // This statement cannot see its own insert or delete, so the count is the likes of the others
  // plus the viewer's own as it is after the change.
  const statement = liked
    ? sql`
      WITH shown AS (
        SELECT e.id FROM (${likeableEvents(viewerId)}) e
        WHERE e.id = ${activityId}::uuid AND e.actor_id <> ${viewer}
      ),
      added AS (
        INSERT INTO likes (user_id, activity_id)
        SELECT ${viewer}, id FROM shown
        ON CONFLICT DO NOTHING
        RETURNING 1
      ),
      -- The author is told (SAG-271, ADR-061), never by somebody they muted: one notice per event,
      -- and a person already in its list of likers neither moves it up nor marks it unread again.
      -- Only a new like: repeating one that is already there tells nobody.
      noticed AS (
        INSERT INTO notifications (user_id, type, payload, dedupe_key)
        SELECT ev.actor_id, ${likeReceivedType}::text,
               jsonb_build_object('activityId', ev.id, 'likerIds', jsonb_build_array(${viewerId}::text)),
               'like:' || ev.id::text
        FROM activity ev JOIN shown ON shown.id = ev.id
        WHERE EXISTS (SELECT 1 FROM added) AND NOT EXISTS (
          SELECT 1 FROM mutes mu WHERE mu.muter_id = ev.actor_id AND mu.muted_id = ${viewer}
        )
        ON CONFLICT (user_id, dedupe_key) DO UPDATE SET
          payload = jsonb_set(
            notifications.payload,
            '{likerIds}',
            coalesce(notifications.payload->'likerIds', '[]'::jsonb) || jsonb_build_array(${viewerId}::text)
          ),
          created_at = now(),
          read_at = NULL
        WHERE NOT coalesce(notifications.payload->'likerIds', '[]'::jsonb) @> jsonb_build_array(${viewerId}::text)
        RETURNING 1
      )
      SELECT (
        SELECT count(*) FROM likes l WHERE l.activity_id = shown.id AND l.user_id <> ${viewer}
      )::int + 1 AS likes
      FROM shown`
    : sql`
      WITH removed AS (
        DELETE FROM likes WHERE user_id = ${viewer} AND activity_id = ${activityId}::uuid
      ),
      shown AS (
        SELECT e.id FROM (${likeableEvents(viewerId)}) e WHERE e.id = ${activityId}::uuid
      )
      SELECT (
        SELECT count(*) FROM likes l JOIN shown ON l.activity_id = shown.id
        WHERE l.user_id <> ${viewer}
      )::int AS likes, EXISTS (SELECT 1 FROM shown) AS shown`;
  const { rows } = await db.execute(statement);
  const [row] = rows;
  if (!row) return null;
  return { likes: row.shown === false ? null : Number(row.likes) };
}

export type ExportedLike = {
  type: string;
  title: string | null;
  createdAt: string;
};

/**
 * The likes of a person for the copy of "My data" (SAG-22, ADR-055): the kind of event, when they
 * liked it, and the title only while the feed still shows that event to them. A title the author
 * has since hidden (a stricter entry or profile, a block, a removed title) is left out, and so is
 * the author's name, always: that is what someone else did.
 */
export async function likesForExport(
  db: ProfileDb,
  userId: string,
): Promise<ExportedLike[]> {
  const { rows } = (await db.execute(sql`
    SELECT a.type::text AS type, still.title, l.created_at
    FROM likes l
    JOIN activity a ON a.id = l.activity_id
    -- One liked event at a time: the filter on the id reaches every branch of the union, so the
    -- tab of everyone is never read for the whole site (SAG-272).
    LEFT JOIN LATERAL (
      SELECT e.title FROM (${likeableEvents(userId)}) e WHERE e.id = l.activity_id LIMIT 1
    ) still ON TRUE
    WHERE l.user_id = ${userId}::uuid
    ORDER BY l.created_at, l.activity_id
  `)) as { rows: Record<string, unknown>[] };
  return rows.map((row) => ({
    type: String(row.type),
    title: text(row.title),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}
