import { sql } from "drizzle-orm";

import {
  maxCustomEntries,
  partsOf,
  type CustomFields,
  type CustomKind,
} from "../custom/schema";
import type { SqlExecutor } from "./clerk-sync";
import { asDate } from "./dates";

/**
 * The titles a person adds because no catalog has them (SAG-19). Every function is one statement,
 * and every write has the id of the person of the session in its `WHERE`: a custom title that is
 * not theirs is the same as one that is not there. The title is a row of `media_items` (type
 * `custom`); its kind, visibility and moderation state are its row of `custom_entries`.
 *
 * The number of parts is kept where the library already reads it: episodes are rows of
 * `media_parts` (season 1 and its episodes), pages and chapters are the total of the owner's
 * library entry, and a movie has none. So the "+1", the end of a title and its progress bar work as
 * for a catalog title, with no new rule in the library.
 */

/** How the moderation of a custom title stands, as the owner and the moderators see it. */
export type CustomState = "private" | "pending" | "approved" | "rejected";

export type OwnCustomEntry = {
  mediaId: string;
  title: string;
  kind: CustomKind;
  year: number | null;
  /** Episodes, pages or chapters (see `partsOf`); null when not said, or for a movie. */
  parts: number | null;
  state: CustomState;
  /** Whether the owner still has it in their library. */
  inLibrary: boolean;
  /** How many of the owner's lists hold it. */
  lists: number;
  updatedAt: Date;
};

// What the owner sees of the moderation: a private title waits for nothing, whatever the column
// says; a rejected one is private again (the moderator made it so), and says it was rejected.
const stateSql = sql`CASE
  WHEN ce.moderation_state = 'rejected' THEN 'rejected'
  WHEN ce.visibility = 'private' THEN 'private'
  ELSE ce.moderation_state::text
END`;

// The parts as the form shows them: the episodes of season 1, or the total of the library entry.
const partsSql = sql`CASE
  WHEN ce.kind IN ('anime', 'series') THEN (
    SELECT nullif(count(*), 0)::int FROM media_parts episode
    WHERE episode.media_id = m.id AND episode.kind = 'episode'
  )
  WHEN ce.kind IN ('book', 'manga') THEN le.progress_total
  ELSE NULL
END`;

const ownColumns = sql`
  m.id AS media_id, m.title, ce.kind::text AS kind, m.year,
  ${partsSql} AS parts, ${stateSql} AS state,
  (le.id IS NOT NULL) AS in_library,
  (
    SELECT count(*)::int FROM list_items li JOIN lists l ON l.id = li.list_id
    WHERE li.media_id = m.id AND l.owner_id = ce.owner_id
  ) AS lists,
  ce.updated_at`;

const toOwn = (row: Record<string, unknown>): OwnCustomEntry => ({
  mediaId: String(row.media_id),
  title: String(row.title),
  kind: String(row.kind) as CustomKind,
  year: row.year === null ? null : Number(row.year),
  parts: row.parts === null ? null : Number(row.parts),
  state: String(row.state) as CustomState,
  inLibrary: Boolean(row.in_library),
  lists: Number(row.lists),
  updatedAt: asDate(row.updated_at),
});

/** The custom titles of the person, newest first. At most `maxCustomEntries`, so no pages. */
export async function listOwnCustomEntries(
  db: SqlExecutor,
  ownerId: string,
): Promise<OwnCustomEntry[]> {
  const { rows } = await db.execute(sql`
    SELECT ${ownColumns}
    FROM custom_entries ce
    JOIN media_items m ON m.id = ce.media_id
    LEFT JOIN library_entries le ON le.media_id = m.id AND le.user_id = ce.owner_id
    WHERE ce.owner_id = ${ownerId}::uuid
    ORDER BY ce.created_at DESC, ce.id DESC
  `);
  return rows.map(toOwn);
}

/** One custom title of the person, or null when it is not theirs or does not exist. */
export async function getOwnCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
): Promise<OwnCustomEntry | null> {
  const { rows } = await db.execute(sql`
    SELECT ${ownColumns}
    FROM custom_entries ce
    JOIN media_items m ON m.id = ce.media_id
    LEFT JOIN library_entries le ON le.media_id = m.id AND le.user_id = ce.owner_id
    WHERE ce.owner_id = ${ownerId}::uuid AND ce.media_id = ${mediaId}::uuid
  `);
  const row = rows[0];
  return row ? toOwn(row) : null;
}

/** The library columns of the parts: pages or chapters count against a total, episodes do not. */
function libraryParts(fields: CustomFields) {
  const counts = partsOf(fields.kind);
  return {
    episodes: counts === "episodes" ? (fields.parts ?? 0) : 0,
    unit: counts === "pages" || counts === "chapters" ? counts : null,
    total: counts === "pages" || counts === "chapters" ? fields.parts : null,
  };
}

export type CreateCustomResult =
  { outcome: "created"; mediaId: string } | { outcome: "limit" };

/**
 * Creates a custom title, its row of `custom_entries`, its episodes and its library entry (as
 * "planned"), unless the person is at the limit. The count, the check and the inserts are one
 * statement. Like the lists (ADR-045) the limit is **soft**: two forms sent at the very same moment
 * each count before the other's insert and can pass it by one; the rate limit of the writes makes
 * that rare, and an extra title costs nothing. A suggested title starts `pending` (the default), so
 * nobody else sees it before a moderator approves it.
 */
export async function createCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  fields: CustomFields,
): Promise<CreateCustomResult> {
  const { episodes, unit, total } = libraryParts(fields);
  const { rows } = await db.execute(sql`
    WITH room AS (
      SELECT 1 FROM (
        SELECT count(*)::int AS made FROM custom_entries WHERE owner_id = ${ownerId}::uuid
      ) mine
      WHERE made < ${maxCustomEntries}::int
    ),
    title AS (
      INSERT INTO media_items (type, title, year)
      SELECT 'custom', ${fields.title}, ${fields.year}::smallint FROM room
      RETURNING id
    ),
    entry AS (
      INSERT INTO custom_entries (media_id, owner_id, kind, visibility)
      SELECT id, ${ownerId}::uuid, ${fields.kind}::media_type, ${fields.visibility}::privacy_level
      FROM title
    ),
    season AS (
      INSERT INTO media_parts (media_id, kind, number)
      SELECT id, 'season', 1 FROM title WHERE ${episodes}::int > 0
      RETURNING id, media_id
    ),
    episodes AS (
      INSERT INTO media_parts (media_id, kind, parent_id, number)
      SELECT season.media_id, 'episode', season.id, n
      FROM season, generate_series(1, ${episodes}::int) AS n
    ),
    library AS (
      INSERT INTO library_entries (user_id, media_id, progress_unit, progress_total)
      SELECT ${ownerId}::uuid, id, ${unit}::text, ${total}::int FROM title
    )
    SELECT id FROM title
  `);
  const id = rows[0]?.id;
  return id
    ? { outcome: "created", mediaId: String(id) }
    : { outcome: "limit" };
}

/**
 * Saves the fields of a custom title of the person. Anything a moderator would have to read again
 * sends it back to `pending`: a change of its text or kind, or suggesting it again after it was
 * private or rejected. A suggested title saved unchanged keeps its decision. Lowering the parts
 * drops the episodes past the new end and brings the progress of the library entry down to it, so
 * the entry never says more was seen than the title has (`library_entries_progress_total_check`). A
 * manga keeps the unit its owner picked in the editor (chapters or volumes).
 */
export async function updateCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
  fields: CustomFields,
): Promise<"saved" | "missing"> {
  const { episodes, unit, total } = libraryParts(fields);
  // The highest progress the entry may keep: the new number of parts, or no cap without one.
  const cap = fields.parts ?? 0;
  const { rows } = await db.execute(sql`
    WITH target AS (
      SELECT ce.id, ce.media_id, ce.kind, ce.visibility, ce.moderation_state, m.title, m.year
      FROM custom_entries ce JOIN media_items m ON m.id = ce.media_id
      WHERE ce.owner_id = ${ownerId}::uuid AND ce.media_id = ${mediaId}::uuid
    ),
    title AS (
      UPDATE media_items m SET title = ${fields.title}, year = ${fields.year}::smallint,
                              updated_at = now()
      FROM target WHERE m.id = target.media_id
    ),
    entry AS (
      UPDATE custom_entries ce SET
        kind = ${fields.kind}::media_type,
        visibility = ${fields.visibility}::privacy_level,
        moderation_state = CASE
          WHEN ${fields.visibility}::privacy_level = 'public'
            AND target.visibility = 'public'
            AND target.title = ${fields.title}
            AND target.year IS NOT DISTINCT FROM ${fields.year}::smallint
            AND target.kind = ${fields.kind}::media_type
          THEN target.moderation_state
          ELSE 'pending'::moderation_state
        END,
        updated_at = now()
      FROM target WHERE ce.id = target.id
    ),
    dropped AS (
      DELETE FROM media_parts p USING target
      WHERE p.media_id = target.media_id
        AND (${episodes}::int = 0 OR (p.kind = 'episode' AND p.number > ${episodes}::int))
    ),
    new_season AS (
      INSERT INTO media_parts (media_id, kind, number)
      SELECT media_id, 'season', 1 FROM target WHERE ${episodes}::int > 0
      ON CONFLICT ON CONSTRAINT media_parts_media_kind_parent_number_unique DO NOTHING
      RETURNING id, media_id
    ),
    season AS (
      SELECT id, media_id FROM new_season
      UNION ALL
      SELECT p.id, p.media_id FROM media_parts p JOIN target ON p.media_id = target.media_id
      WHERE p.kind = 'season' AND p.number = 1 AND p.parent_id IS NULL AND ${episodes}::int > 0
    ),
    episodes AS (
      INSERT INTO media_parts (media_id, kind, parent_id, number)
      SELECT season.media_id, 'episode', season.id, n
      FROM season, generate_series(1, ${episodes}::int) AS n
      ON CONFLICT ON CONSTRAINT media_parts_media_kind_parent_number_unique DO NOTHING
    ),
    library AS (
      UPDATE library_entries le SET
        progress_unit = CASE
          WHEN ${fields.kind}::text = 'manga' AND le.progress_unit IN ('chapters', 'volumes')
          THEN le.progress_unit
          ELSE ${unit}::text
        END,
        progress_total = ${total}::int,
        progress = CASE
          WHEN ${cap}::int > 0 AND le.progress > ${cap}::int THEN ${cap}::int
          ELSE le.progress
        END,
        updated_at = now()
      FROM target
      WHERE le.media_id = target.media_id AND le.user_id = ${ownerId}::uuid
    )
    SELECT count(*)::int AS found FROM target
  `);
  return Number(rows[0]?.found) > 0 ? "saved" : "missing";
}

/**
 * Deletes a custom title of the person: the title row, and with it (foreign keys that cascade) its
 * row of `custom_entries`, its parts, its library entry and its place in every list. A report about
 * it stays, as reports outlive what they are about. Returns whether something was deleted.
 */
export async function deleteCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH gone AS (
      DELETE FROM media_items m USING custom_entries ce
      WHERE m.id = ${mediaId}::uuid AND ce.media_id = m.id AND ce.owner_id = ${ownerId}::uuid
      RETURNING m.id
    )
    SELECT count(*)::int AS deleted FROM gone
  `);
  return Number(rows[0]?.deleted) > 0;
}
