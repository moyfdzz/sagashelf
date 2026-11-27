import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { pinnedFavoritesLimit } from "../library/schema";
import { adultShownSql, localizedTitleSql } from "./titles";
import type { Locale } from "../providers/types";

/**
 * The places of the favorites a person pinned to their profile (SAG-275, ADR-069). Each write is
 * one statement with the id of the session in its `WHERE`, and numbers every pinned favorite of the
 * person again from 0 (by place, then id), so a gap left by an unmarked or removed favorite closes
 * with the next write. None of them moves `updated_at`: a raw statement leaves it as it is.
 */

/** What pinning, unpinning or moving a favorite did. */
export type PinOutcome =
  /** Done, or nothing to do (already pinned, already at that end). */
  | "saved"
  /** The person has no such favorite (or no such pinned favorite, to unpin or move). */
  | "missing"
  /** Twelve are pinned already: one must be unpinned first. */
  | "full"
  /** Another change of the same person's places ran at the same moment: try again. */
  | "conflict";

// A unique violation of the places: two writes of the same person's places crossed, and each
// renumbered from what it read (Drizzle keeps the driver error in `cause`).
const crossedAnotherWrite = (error: unknown): boolean => {
  const cause = (error as { cause?: unknown }).cause ?? error;
  return (cause as { code?: string }).code === "23505";
};

async function firstRow(
  db: SqlExecutor,
  query: SQL,
): Promise<Record<string, unknown> | "conflict"> {
  try {
    const { rows } = await db.execute(query);
    return rows[0] ?? {};
  } catch (error) {
    if (crossedAnotherWrite(error)) return "conflict";
    throw error;
  }
}

// The pinned favorites of one person, numbered again from 0.
const pinnedOf = (userId: string) => sql`
  SELECT id, media_id, (row_number() OVER (ORDER BY favorite_rank, id) - 1)::int AS n
  FROM library_entries
  WHERE user_id = ${userId}::uuid AND favorite_rank IS NOT NULL`;

/**
 * Pins a favorite of this person after the ones already pinned. Pinning one that is pinned
 * already changes nothing; a thirteenth is refused (`full`).
 */
export async function pinFavorite(
  db: SqlExecutor,
  userId: string,
  mediaId: string,
): Promise<PinOutcome> {
  const row = await firstRow(
    db,
    sql`
    WITH target AS (
      SELECT id, favorite_rank FROM library_entries
      WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
        AND favorited_at IS NOT NULL
    ),
    pinned AS (${pinnedOf(userId)}),
    next AS (
      SELECT id, n FROM pinned
      UNION ALL
      SELECT t.id, (SELECT count(*) FROM pinned)::int FROM target t WHERE t.favorite_rank IS NULL
    ),
    changed AS (
      UPDATE library_entries le SET favorite_rank = nx.n
      FROM next nx
      WHERE le.id = nx.id AND le.favorite_rank IS DISTINCT FROM nx.n
        AND EXISTS (SELECT 1 FROM target WHERE favorite_rank IS NULL)
        AND (SELECT count(*) FROM pinned) < ${pinnedFavoritesLimit}::int
      RETURNING le.id
    )
    SELECT (SELECT count(*) FROM target)::int AS found,
           (SELECT count(*) FROM target WHERE favorite_rank IS NOT NULL)::int AS already,
           (SELECT count(*) FROM pinned)::int AS pinned`,
  );
  if (row === "conflict") return row;
  if (Number(row.found) !== 1) return "missing";
  if (Number(row.already) === 1) return "saved";
  return Number(row.pinned) >= pinnedFavoritesLimit ? "full" : "saved";
}

/** Takes a favorite off the profile; it stays a favorite. `missing` when it was not pinned. */
export async function unpinFavorite(
  db: SqlExecutor,
  userId: string,
  mediaId: string,
): Promise<PinOutcome> {
  const row = await firstRow(
    db,
    sql`
    WITH target AS (
      SELECT id FROM library_entries
      WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
        AND favorite_rank IS NOT NULL
    ),
    rest AS (
      SELECT id, (row_number() OVER (ORDER BY favorite_rank, id) - 1)::int AS n
      FROM library_entries
      WHERE user_id = ${userId}::uuid AND favorite_rank IS NOT NULL
        AND id NOT IN (SELECT id FROM target)
    ),
    next AS (
      SELECT id, n FROM rest
      UNION ALL
      SELECT id, NULL::int FROM target
    ),
    changed AS (
      UPDATE library_entries le SET favorite_rank = nx.n
      FROM next nx
      WHERE le.id = nx.id AND le.favorite_rank IS DISTINCT FROM nx.n
        AND EXISTS (SELECT 1 FROM target)
      RETURNING le.id
    )
    SELECT count(*)::int AS found FROM target`,
  );
  if (row === "conflict") return row;
  return Number(row.found) === 1 ? "saved" : "missing";
}

/**
 * Moves a pinned favorite one place up or down by swapping it with its neighbour, like
 * `moveListItem`. A favorite already at the end it is moved towards stays where it is, which is not
 * an error. The unique constraint of the places is checked at the end of the statement, so the
 * swap does not collide with itself.
 */
export async function moveFavorite(
  db: SqlExecutor,
  userId: string,
  mediaId: string,
  direction: "up" | "down",
): Promise<PinOutcome> {
  const step = direction === "up" ? -1 : 1;
  const row = await firstRow(
    db,
    sql`
    WITH ordered AS (${pinnedOf(userId)}),
    target AS (SELECT n FROM ordered WHERE media_id = ${mediaId}::uuid),
    renumbered AS (
      SELECT o.id,
             CASE WHEN t.n + ${step}::int < 0
                    OR t.n + ${step}::int >= (SELECT count(*) FROM ordered) THEN o.n
                  WHEN o.n = t.n THEN t.n + ${step}::int
                  WHEN o.n = t.n + ${step}::int THEN t.n
                  ELSE o.n END AS next
      FROM ordered o, target t
    ),
    changed AS (
      UPDATE library_entries le SET favorite_rank = r.next
      FROM renumbered r
      WHERE le.id = r.id AND le.favorite_rank IS DISTINCT FROM r.next
      RETURNING le.id
    )
    SELECT count(*)::int AS found FROM target`,
  );
  if (row === "conflict") return row;
  return Number(row.found) === 1 ? "saved" : "missing";
}

/** Whether this person has pinned any favorite (SAG-275): an import keeps the file's places only when not. */
export async function hasPinnedFavorites(
  db: SqlExecutor,
  userId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM library_entries
      WHERE user_id = ${userId}::uuid AND favorite_rank IS NOT NULL
    ) AS pinned
  `);
  return Boolean(rows[0]?.pinned);
}

export type PinnedFavorite = {
  mediaId: string;
  title: string;
  type: string;
  year: number | null;
  imageUrl: string | null;
};

/**
 * The favorites this person pinned, in their order, for the page where they order them. The owner
 * reads their own: a title they made for themselves is listed (it is theirs, like `addListItem`),
 * and an adult title only while they have adult titles on, like the rest of their library (SAG-70).
 */
export async function listPinnedFavorites(
  db: SqlExecutor,
  userId: string,
  locale: Locale,
): Promise<PinnedFavorite[]> {
  const { rows } = await db.execute(sql`
    SELECT le.media_id, ${localizedTitleSql("m", locale)} AS title, m.type::text AS type,
           m.year, m.image_url
    FROM library_entries le
    JOIN media_items m ON m.id = le.media_id
    WHERE le.user_id = ${userId}::uuid AND le.favorite_rank IS NOT NULL
      AND ${adultShownSql("m", userId)}
    ORDER BY le.favorite_rank, le.id
  `);
  return rows.map((row) => ({
    mediaId: String(row.media_id),
    title: String(row.title),
    type: String(row.type),
    year: row.year === null ? null : Number(row.year),
    imageUrl: row.image_url === null ? null : String(row.image_url),
  }));
}
