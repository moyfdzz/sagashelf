import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import type { LocalizedText } from "./schema/shared";
import {
  isWikidataFormat,
  type WikidataFormat,
} from "../providers/wikidata/map";

/**
 * What the curation screen reads and writes (SAG-92, ADR-026). Every write is one statement that
 * also adds its row to `audit_log` (who, what, which saga; never a token or an address), so a change
 * and its record are kept together or not at all. Any edit makes the saga the screen's own
 * (`origin = 'admin'`): the curated file never saves it over again.
 */

export type SagaStatus = "draft" | "published";
export type SagaOrigin = "file" | "admin" | "wikidata";

export type AdminSaga = {
  id: string;
  slug: string;
  title: string;
  titles: LocalizedText;
  status: SagaStatus;
  origin: SagaOrigin;
  members: number;
  /** The members Wikidata has described, which are the ones a visitor sees. */
  described: number;
};

const statusOf = (value: unknown): SagaStatus =>
  value === "draft" ? "draft" : "published";
const originOf = (value: unknown): SagaOrigin =>
  value === "admin" || value === "wikidata" ? value : "file";

/** Every saga, the drafts first, so what waits for review is at the top. */
export async function listSagasForAdmin(db: SqlExecutor): Promise<AdminSaga[]> {
  const { rows } = await db.execute(sql`
    SELECT s.id, s.slug, s.title, s.titles, s.status, s.origin,
           (SELECT count(*)::int FROM saga_wikidata_members m WHERE m.saga_id = s.id) AS members,
           (SELECT count(*)::int FROM saga_wikidata_members m
              JOIN wikidata_items i ON i.qid = m.qid AND i.details_at IS NOT NULL
              WHERE m.saga_id = s.id) AS described
    FROM sagas s
    ORDER BY (s.status = 'draft') DESC, s.slug
  `);
  return rows.map((row) => ({
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    titles: (row.titles as LocalizedText | null) ?? {},
    status: statusOf(row.status),
    origin: originOf(row.origin),
    members: Number(row.members),
    described: Number(row.described),
  }));
}

export type AdminSagaMember = {
  qid: string;
  position: number;
  /** Null until the cron has described the item. */
  format: WikidataFormat | null;
  labels: LocalizedText;
  year: number | null;
};

export type AdminSagaPage = {
  saga: Omit<AdminSaga, "members" | "described">;
  members: AdminSagaMember[];
};

/** One saga with all its members, in the order of the story, whether Wikidata described them or not. */
export async function getSagaForAdmin(
  db: SqlExecutor,
  id: string,
): Promise<AdminSagaPage | null> {
  const { rows } = await db.execute(sql`
    SELECT s.id, s.slug, s.title, s.titles, s.status, s.origin,
           m.qid, m.position, i.format, i.labels, i.year, i.details_at
    FROM sagas s
    LEFT JOIN saga_wikidata_members m ON m.saga_id = s.id
    LEFT JOIN wikidata_items i ON i.qid = m.qid
    WHERE s.id = ${id}::uuid
    ORDER BY m.position NULLS LAST, m.qid
  `);
  const first = rows[0];
  if (!first) return null;
  return {
    saga: {
      id: String(first.id),
      slug: String(first.slug),
      title: String(first.title),
      titles: (first.titles as LocalizedText | null) ?? {},
      status: statusOf(first.status),
      origin: originOf(first.origin),
    },
    members: rows.flatMap((row) =>
      row.qid
        ? [
            {
              qid: String(row.qid),
              position: Number(row.position),
              format:
                row.details_at && isWikidataFormat(row.format)
                  ? row.format
                  : null,
              labels: row.details_at
                ? ((row.labels as LocalizedText | null) ?? {})
                : {},
              year: typeof row.year === "number" ? row.year : null,
            },
          ]
        : [],
    ),
  };
}

/** Creates a draft that only an administrator sees. Null when the address (slug) is taken. */
export async function createSaga(
  db: SqlExecutor,
  input: { slug: string; titles: { es: string; en: string }; actorId: string },
): Promise<string | null> {
  const { rows } = await db.execute(sql`
    WITH created AS (
      INSERT INTO sagas (slug, title, titles, status, origin)
      VALUES (${input.slug}, ${input.titles.en}, ${JSON.stringify(input.titles)}::jsonb,
              'draft', 'admin')
      ON CONFLICT (slug) DO NOTHING
      RETURNING id, slug
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${input.actorId}::uuid, 'saga.create', 'saga', id,
             jsonb_build_object('slug', slug)
      FROM created
    )
    SELECT id FROM created
  `);
  return rows[0]?.id ? String(rows[0].id) : null;
}

/** Publishes or unpublishes a saga. False when there is no such saga. */
export async function setSagaStatus(
  db: SqlExecutor,
  id: string,
  status: SagaStatus,
  actorId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH changed AS (
      UPDATE sagas SET status = ${status}, origin = 'admin', updated_at = now()
      WHERE id = ${id}::uuid
      RETURNING id, slug
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid,
             CASE WHEN ${status} = 'published' THEN 'saga.publish' ELSE 'saga.unpublish' END,
             'saga', id, jsonb_build_object('slug', slug)
      FROM changed
    )
    SELECT count(*)::int AS changed FROM changed
  `);
  return Number(rows[0]?.changed) > 0;
}

/**
 * Deletes a saga and its works, and remembers in `deleted_sagas` its address, who owned it, its
 * franchise and its works, so neither the sync of the curated file nor the drafts of Wikidata bring
 * it back (SAG-312). False when there is no such saga.
 */
export async function deleteSaga(
  db: SqlExecutor,
  id: string,
  actorId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH members AS (
      -- Read before the delete: the statement sees the rows as they were when it started.
      SELECT coalesce(array_agg(qid ORDER BY qid), '{}'::text[]) AS qids
      FROM saga_wikidata_members WHERE saga_id = ${id}::uuid
    ),
    removed AS (
      DELETE FROM sagas WHERE id = ${id}::uuid
      RETURNING id, slug, origin, franchise_qid
    ),
    remembered AS (
      INSERT INTO deleted_sagas (slug, origin, franchise_qid, member_qids)
      SELECT r.slug, r.origin, r.franchise_qid, m.qids FROM removed r CROSS JOIN members m
      ON CONFLICT (slug) DO UPDATE SET
        -- A saga of the file or of the screen keeps the file from saving the address again.
        origin = CASE WHEN deleted_sagas.origin = 'wikidata' THEN EXCLUDED.origin
                      ELSE deleted_sagas.origin END,
        franchise_qid = coalesce(EXCLUDED.franchise_qid, deleted_sagas.franchise_qid),
        member_qids = ARRAY(
          SELECT DISTINCT q FROM unnest(deleted_sagas.member_qids || EXCLUDED.member_qids) AS q
          ORDER BY q
        ),
        deleted_at = now()
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.delete', 'saga', id,
             jsonb_strip_nulls(jsonb_build_object('slug', slug, 'franchise', franchise_qid))
      FROM removed
    )
    SELECT count(*)::int AS removed FROM removed
  `);
  return Number(rows[0]?.removed) > 0;
}

/** Changes the names of a saga, never its address. False when there is no such saga. */
export async function renameSaga(
  db: SqlExecutor,
  id: string,
  titles: { es: string; en: string },
  actorId: string,
): Promise<boolean> {
  // The audit row keeps both names, before and after, so a rename can be read and undone from the
  // log (SAG-203). The old names are read with a lock: a rename running at the same moment waits,
  // and this one then reads the name that rename left, not the one before it. An old name that was
  // empty is recorded as the English name the saga showed in its place.
  const { rows } = await db.execute(sql`
    WITH old AS (
      SELECT id, title, titles FROM sagas WHERE id = ${id}::uuid FOR UPDATE
    ),
    changed AS (
      UPDATE sagas s SET title = ${titles.en}, titles = ${JSON.stringify(titles)}::jsonb,
                         origin = 'admin', updated_at = now()
      FROM old
      WHERE s.id = old.id
      RETURNING s.id, s.slug, s.titles AS new_titles, old.title AS old_title,
                old.titles AS old_titles
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.rename', 'saga', id,
             jsonb_build_object(
               'slug', slug,
               'fromEs', coalesce(nullif(old_titles ->> 'es', ''), old_title),
               'fromEn', coalesce(nullif(old_titles ->> 'en', ''), old_title),
               'toEs', new_titles ->> 'es',
               'toEn', new_titles ->> 'en'
             )
      FROM changed
    )
    SELECT count(*)::int AS changed FROM changed
  `);
  return Number(rows[0]?.changed) > 0;
}

// The place of a work in a saga is unique (migration 0051, SAG-202). An add or a move reads the
// places as they were when its statement started; when another change of the same saga committed
// while it waited, it can write a place already taken, and the rule undoes it whole at its end,
// its audit row included. It is then tried once more, now after that change; a second clash is
// thrown like any other error. Each try is its own statement: inside a transaction the first clash
// would abort the transaction and the second try could not run, so these are never called in one.
const placeTaken = (error: unknown): boolean => {
  // Drizzle wraps the driver error and keeps it in `cause`.
  const cause = (error as { cause?: unknown }).cause ?? error;
  const { code, constraint } = cause as { code?: string; constraint?: string };
  return (
    code === "23505" &&
    constraint === "saga_wikidata_members_saga_position_unique"
  );
};

async function onceMoreIfPlaceTaken<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!placeTaken(error)) throw error;
    return write();
  }
}

/**
 * Adds a work at the end of the story. `found` says the saga exists, `added` that the work was new.
 * The saga's row is locked first, as the sync of the curated file does, so the two never wait for
 * each other in opposite orders.
 */
export function addSagaMember(
  db: SqlExecutor,
  id: string,
  qid: string,
  actorId: string,
): Promise<{ found: boolean; added: boolean }> {
  return onceMoreIfPlaceTaken(() => addSagaMemberOnce(db, id, qid, actorId));
}

async function addSagaMemberOnce(
  db: SqlExecutor,
  id: string,
  qid: string,
  actorId: string,
): Promise<{ found: boolean; added: boolean }> {
  const { rows } = await db.execute(sql`
    WITH target AS (SELECT id FROM sagas WHERE id = ${id}::uuid FOR UPDATE),
    added AS (
      INSERT INTO saga_wikidata_members (saga_id, qid, position)
      SELECT t.id, ${qid},
             coalesce((SELECT max(position) + 1 FROM saga_wikidata_members
                       WHERE saga_id = t.id), 0)
      FROM target t
      ON CONFLICT (saga_id, qid) DO NOTHING
      RETURNING saga_id
    ),
    touched AS (
      UPDATE sagas SET origin = 'admin', updated_at = now()
      WHERE id IN (SELECT saga_id FROM added)
      RETURNING id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.member_add', 'saga', saga_id,
             jsonb_build_object('qid', ${qid}::text)
      FROM added
    )
    SELECT (SELECT count(*) FROM target)::int AS found,
           (SELECT count(*) FROM added)::int AS added
  `);
  return {
    found: Number(rows[0]?.found) > 0,
    added: Number(rows[0]?.added) > 0,
  };
}

/** Takes a work out of a saga. False when the saga did not have it. */
export async function removeSagaMember(
  db: SqlExecutor,
  id: string,
  qid: string,
  actorId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH removed AS (
      DELETE FROM saga_wikidata_members WHERE saga_id = ${id}::uuid AND qid = ${qid}
      RETURNING saga_id
    ),
    touched AS (
      UPDATE sagas SET origin = 'admin', updated_at = now()
      WHERE id IN (SELECT saga_id FROM removed)
      RETURNING id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.member_remove', 'saga', saga_id,
             jsonb_build_object('qid', ${qid}::text)
      FROM removed
    )
    SELECT count(*)::int AS removed FROM removed
  `);
  return Number(rows[0]?.removed) > 0;
}

/**
 * Moves a work one place up or down. The works of the saga are numbered again from 0 in the order
 * they show (place, then the Wikidata code) with the two neighbours swapped, so two works that
 * shared a place before end in different places (SAG-202). Only the rows whose place changes are
 * written. False when nothing moved: it is already first or last, or the saga does not have it.
 * The saga's row is locked first, as an add and the sync of the curated file do.
 */
export function moveSagaMember(
  db: SqlExecutor,
  id: string,
  qid: string,
  direction: "up" | "down",
  actorId: string,
): Promise<boolean> {
  return onceMoreIfPlaceTaken(() =>
    moveSagaMemberOnce(db, id, qid, direction, actorId),
  );
}

async function moveSagaMemberOnce(
  db: SqlExecutor,
  id: string,
  qid: string,
  direction: "up" | "down",
  actorId: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH locked AS (SELECT id FROM sagas WHERE id = ${id}::uuid FOR UPDATE),
    ordered AS (
      SELECT qid, (row_number() OVER (ORDER BY position, qid) - 1)::int AS place
      FROM saga_wikidata_members
      WHERE saga_id IN (SELECT id FROM locked)
    ),
    me AS (SELECT place FROM ordered WHERE qid = ${qid}),
    other AS (
      SELECT o.qid, o.place FROM ordered o JOIN me
        ON o.place = me.place + (CASE WHEN ${direction}::text = 'up' THEN -1 ELSE 1 END)
    ),
    wanted AS (
      SELECT o.qid,
             CASE WHEN o.qid = ${qid} THEN (SELECT place FROM other)
                  WHEN o.qid = (SELECT qid FROM other) THEN (SELECT place FROM me)
                  ELSE o.place END AS place
      FROM ordered o
      WHERE EXISTS (SELECT 1 FROM other)
    ),
    moved AS (
      UPDATE saga_wikidata_members m SET position = w.place, updated_at = now()
      FROM wanted w
      WHERE m.saga_id = ${id}::uuid AND m.qid = w.qid AND m.position <> w.place
      RETURNING 1
    ),
    touched AS (
      UPDATE sagas SET origin = 'admin', updated_at = now()
      WHERE id = ${id}::uuid AND EXISTS (SELECT 1 FROM moved)
      RETURNING id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.member_move', 'saga', id,
             jsonb_build_object('qid', ${qid}::text, 'direction', ${direction}::text)
      FROM touched
    )
    SELECT count(*)::int AS moved FROM moved
  `);
  return Number(rows[0]?.moved) > 0;
}
