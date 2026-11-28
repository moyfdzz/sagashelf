import { sql, type SQL } from "drizzle-orm";

import {
  customKinds,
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
 * The number of parts the owner gave is `custom_entries.parts`, what the form shows. The library
 * keeps its own copy where it already reads one: episodes are rows of `media_parts` (season 1 and
 * its episodes), pages and chapters are the total of the owner's library entry, and a movie has
 * none. So the "+1", the end of a title and its progress bar work as for a catalog title, with no
 * new rule in the library, and a title taken out of the library keeps its parts.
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

/**
 * What a kind counts (`partsOf`) as SQL: 'episodes', 'pages', 'chapters' or 'none'. Built from
 * `partsOf`, so the rule is written once. `kind` is a SQL expression of the kind.
 */
const countsSql = (kind: SQL) =>
  sql`(CASE ${sql.join(
    customKinds.map(
      (one) => sql`WHEN ${kind}::text = ${one} THEN ${partsOf(one) ?? "none"}`,
    ),
    sql` `,
  )} END)`;

/** The unit of a library entry for a kind: pages or chapters, or null when it counts episodes. */
const unitSql = (kind: SQL) =>
  sql`(CASE WHEN ${countsSql(kind)} IN ('pages', 'chapters') THEN ${countsSql(kind)} END)`;

const ownColumns = sql`
  m.id AS media_id, m.title, ce.kind::text AS kind, m.year,
  ce.parts, ${stateSql} AS state,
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

/** How many custom titles the person has, to know whether they may add one. */
export async function countOwnCustomEntries(
  db: SqlExecutor,
  ownerId: string,
): Promise<number> {
  const { rows } = await db.execute(sql`
    SELECT count(*)::int AS made FROM custom_entries WHERE owner_id = ${ownerId}::uuid
  `);
  return Number(rows[0]?.made ?? 0);
}

/** The library columns of the parts: pages or chapters count against a total, episodes do not. */
function libraryParts(fields: CustomFields) {
  const counts = partsOf(fields.kind);
  return {
    counts: counts ?? "none",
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
      INSERT INTO custom_entries (media_id, owner_id, kind, parts, visibility)
      SELECT id, ${ownerId}::uuid, ${fields.kind}::media_type, ${fields.parts}::int,
             ${fields.visibility}::privacy_level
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
 * Saves the fields of a custom title of the person. A change a moderator would have to read again
 * (its title, year, kind, or who may see it) sends it back to `pending` and moves its version
 * (`updated_at`), so a decision taken on the old text is refused; a save that changes none of them
 * keeps its state and its version, a rejected title included. The library entry follows the parts:
 * episodes past a lower end go, a completed entry stays complete at the new end, progress never
 * passes the end (`library_entries_progress_total_check`), and it starts again from 0 when the kind
 * now counts something else (pages after episodes). A manga its owner reads by volumes in the editor
 * keeps its volumes: the form counts chapters, so it does not touch that total.
 */
export async function updateCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
  fields: CustomFields,
): Promise<"saved" | "missing"> {
  const { counts, episodes, unit, total } = libraryParts(fields);
  // The highest progress the entry may keep: the new number of parts, or no cap without one.
  const cap = fields.parts ?? 0;
  const { rows } = await db.execute(sql`
    WITH target AS (
      SELECT ce.id, ce.media_id, ce.kind, ce.moderation_state, ce.updated_at,
             NOT (
               m.title = ${fields.title}
               AND m.year IS NOT DISTINCT FROM ${fields.year}::smallint
               AND ce.kind = ${fields.kind}::media_type
               AND ce.visibility = ${fields.visibility}::privacy_level
             ) AS changed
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
        parts = ${fields.parts}::int,
        visibility = ${fields.visibility}::privacy_level,
        moderation_state = CASE
          WHEN target.changed THEN 'pending'::moderation_state ELSE target.moderation_state
        END,
        updated_at = CASE WHEN target.changed THEN now() ELSE target.updated_at END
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
    entry_now AS (
      SELECT le.id,
             (target.kind = 'manga' AND ${fields.kind}::text = 'manga'
               AND le.progress_unit = 'volumes') AS volumes,
             ${countsSql(sql`target.kind`)} = ${counts} AS same_counts
      FROM library_entries le JOIN target ON le.media_id = target.media_id
      WHERE le.user_id = ${ownerId}::uuid
    ),
    library AS (
      UPDATE library_entries le SET
        progress_unit = CASE WHEN e.volumes THEN 'volumes' ELSE ${unit}::text END,
        progress_total = CASE WHEN e.volumes THEN le.progress_total ELSE ${total}::int END,
        progress = CASE
          WHEN e.volumes THEN le.progress
          WHEN le.status = 'completed' AND ${cap}::int > 0 THEN ${cap}::int
          WHEN NOT e.same_counts THEN 0
          WHEN ${cap}::int > 0 AND le.progress > ${cap}::int THEN ${cap}::int
          ELSE le.progress
        END,
        updated_at = now()
      FROM entry_now e
      WHERE le.id = e.id
    )
    SELECT count(*)::int AS found FROM target
  `);
  return Number(rows[0]?.found) > 0 ? "saved" : "missing";
}

/**
 * Puts a custom title of the person back in their library, as "planned", with the parts it says it
 * has (`addEntry` takes only catalog titles). A title that is already there stays as it is. Returns
 * false when the title is not theirs.
 */
export async function trackCustomEntry(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH target AS (
      SELECT ce.media_id, ${unitSql(sql`ce.kind`)} AS unit, ce.parts
      FROM custom_entries ce
      WHERE ce.owner_id = ${ownerId}::uuid AND ce.media_id = ${mediaId}::uuid
    ),
    added AS (
      INSERT INTO library_entries (user_id, media_id, progress_unit, progress_total)
      SELECT ${ownerId}::uuid, media_id, unit, CASE WHEN unit IS NULL THEN NULL ELSE parts END
      FROM target
      ON CONFLICT ON CONSTRAINT library_entries_user_media_unique DO NOTHING
    )
    SELECT count(*)::int AS found FROM target
  `);
  return Number(rows[0]?.found) > 0;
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
