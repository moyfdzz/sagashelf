import { sql } from "drizzle-orm";

import type { LocalizedText } from "./schema/shared";
import type { SqlExecutor } from "./clerk-sync";
import { asDate } from "./dates";
import type { ProfileDb } from "./profile";
import { onceMoreIfPlaceTaken } from "./sagas-admin";
import {
  maxPendingSuggestions,
  type SuggestionNotice,
} from "../sagas/suggestion-values";

/**
 * The suggestions of a work a saga is missing (SAG-93, ADR-079): a person sends one from the saga's
 * page, and an administrator adds the work to the saga or turns it down from the queue.
 */

/** A saga's name in both languages, always both. */
type SagaNames = Record<"es" | "en", string>;

/** The name of a saga in each language; the main one stands in for a language it lacks. */
function titlesOf(row: Record<string, unknown>): SagaNames {
  const titles = (row.titles ?? {}) as LocalizedText;
  const fallback = String(row.title);
  return { es: titles.es || fallback, en: titles.en || fallback };
}

/** A published saga a person may suggest a work for, by its address. */
type SuggestableSaga = { id: string; slug: string; titles: SagaNames };

export async function findSuggestableSaga(
  db: SqlExecutor,
  slug: string,
): Promise<SuggestableSaga | null> {
  const { rows } = await db.execute(sql`
    SELECT id, slug, title, titles FROM sagas WHERE slug = ${slug} AND status = 'published'
  `);
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    slug: String(row.slug),
    titles: titlesOf(row),
  };
}

/**
 * Saves a suggestion for a published saga, by the person of the session. Refused while the same
 * person has the same work (by its words, any case) waiting for that saga, and while they have
 * `maxPendingSuggestions` waiting: both are counted in the statement that writes.
 */
export async function suggestSagaWork(
  db: SqlExecutor,
  suggestion: {
    authorId: string;
    sagaId: string;
    work: string;
    qid: string | null;
    note: string | null;
  },
): Promise<SuggestionNotice | "unavailable"> {
  const { authorId, sagaId, work, qid, note } = suggestion;
  const { rows } = await db.execute(sql`
    WITH saga AS (SELECT id FROM sagas WHERE id = ${sagaId}::uuid AND status = 'published'),
    waiting AS (
      SELECT count(*)::int AS made FROM saga_suggestions
      WHERE author_id = ${authorId}::uuid AND state = 'pending'
    ),
    inserted AS (
      INSERT INTO saga_suggestions (saga_id, author_id, work, qid, note)
      SELECT saga.id, ${authorId}::uuid, ${work}, ${qid}, ${note}
      FROM saga, waiting WHERE waiting.made < ${maxPendingSuggestions}::int
      ON CONFLICT DO NOTHING
      RETURNING id
    )
    SELECT (SELECT count(*) FROM saga)::int AS found,
           (SELECT made FROM waiting) AS made,
           (SELECT count(*) FROM inserted)::int AS created
  `);
  const row = rows[0] ?? {};
  if (Number(row.found) === 0) return "unavailable";
  if (Number(row.created) === 1) return "sent";
  return Number(row.made) >= maxPendingSuggestions ? "limit" : "duplicate";
}

/** A suggestion waiting for a decision, as the queue shows it. */
type PendingSuggestion = {
  id: string;
  sagaId: string;
  sagaSlug: string;
  sagaTitles: SagaNames;
  work: string;
  qid: string | null;
  note: string | null;
  username: string;
  createdAt: Date;
};

/** How many suggestions one page of the queue shows, oldest first. */
export const suggestionQueuePageSize = 25;

/**
 * The suggestions that wait for a decision, oldest first, one row more than a page so the caller
 * knows whether there is a next one. For the administration only: it reads every person's
 * suggestions, which is the point of the queue. An erased author's suggestions are gone with them.
 */
export async function listPendingSuggestions(
  db: SqlExecutor,
  limit: number,
  offset: number,
): Promise<PendingSuggestion[]> {
  const { rows } = await db.execute(sql`
    SELECT ss.id, s.id AS saga_id, s.slug, s.title, s.titles, ss.work, ss.qid, ss.note,
           u.username::text AS username, ss.created_at
    FROM saga_suggestions ss
    JOIN sagas s ON s.id = ss.saga_id
    JOIN users u ON u.id = ss.author_id
    WHERE ss.state = 'pending'
    ORDER BY ss.created_at, ss.id
    LIMIT ${limit}::int OFFSET ${offset}::int
  `);
  return rows.map((row) => {
    return {
      id: String(row.id),
      sagaId: String(row.saga_id),
      sagaSlug: String(row.slug),
      sagaTitles: titlesOf(row),
      work: String(row.work),
      qid: row.qid === null ? null : String(row.qid),
      note: row.note === null ? null : String(row.note),
      username: String(row.username),
      createdAt: asDate(row.created_at),
    };
  });
}

/** What accepting a suggestion did. */
type AcceptOutcome = "accepted" | "already_there" | "changed";

/**
 * Accepts a waiting suggestion as the administrator of the session: adds the item to the end of the
 * saga's story (as `addSagaMember` does, so the saga becomes the screen's), marks the suggestion
 * approved with that item, and writes both audit entries, in one statement. A work the saga already
 * had is still an approved suggestion (`already_there`). `changed` when the suggestion was decided
 * or is gone. The saga's row is locked first, as every change of a saga does.
 */
export function acceptSuggestion(
  db: SqlExecutor,
  actorId: string,
  id: string,
  qid: string,
): Promise<AcceptOutcome> {
  return onceMoreIfPlaceTaken(() => acceptSuggestionOnce(db, actorId, id, qid));
}

async function acceptSuggestionOnce(
  db: SqlExecutor,
  actorId: string,
  id: string,
  qid: string,
): Promise<AcceptOutcome> {
  const { rows } = await db.execute(sql`
    WITH target AS (
      SELECT s.id FROM sagas s
      WHERE s.id = (SELECT saga_id FROM saga_suggestions WHERE id = ${id}::uuid)
      FOR UPDATE
    ),
    chosen AS (
      SELECT ss.id, ss.saga_id FROM saga_suggestions ss
      WHERE ss.id = ${id}::uuid AND ss.state = 'pending'
        AND ss.saga_id IN (SELECT id FROM target)
      FOR UPDATE
    ),
    added AS (
      INSERT INTO saga_wikidata_members (saga_id, qid, position)
      SELECT c.saga_id, ${qid},
             coalesce((SELECT max(position) + 1 FROM saga_wikidata_members
                       WHERE saga_id = c.saga_id), 0)
      FROM chosen c
      ON CONFLICT (saga_id, qid) DO NOTHING
      RETURNING saga_id
    ),
    touched AS (
      UPDATE sagas SET origin = 'admin', updated_at = now()
      WHERE id IN (SELECT saga_id FROM added)
      RETURNING id
    ),
    decided AS (
      UPDATE saga_suggestions SET state = 'approved', qid = ${qid}, updated_at = now()
      WHERE id IN (SELECT id FROM chosen)
      RETURNING id, saga_id
    ),
    logged_member AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga.member_add', 'saga', saga_id,
             jsonb_build_object('qid', ${qid}::text, 'suggestion', ${id}::text)
      FROM added
    ),
    logged_decision AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga_suggestion.approved', 'saga_suggestion', id,
             jsonb_build_object('qid', ${qid}::text, 'saga', saga_id::text)
      FROM decided
    )
    SELECT (SELECT count(*) FROM decided)::int AS decided,
           (SELECT count(*) FROM added)::int AS added
  `);
  const row = rows[0] ?? {};
  if (Number(row.decided) !== 1) return "changed";
  return Number(row.added) === 1 ? "accepted" : "already_there";
}

/**
 * Turns down a waiting suggestion as the administrator of the session, with its audit entry in the
 * same statement. False when it was decided or is gone.
 */
export async function rejectSuggestion(
  db: SqlExecutor,
  actorId: string,
  id: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    WITH decided AS (
      UPDATE saga_suggestions SET state = 'rejected', updated_at = now()
      WHERE id = ${id}::uuid AND state = 'pending'
      RETURNING id, saga_id
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, 'saga_suggestion.rejected', 'saga_suggestion', id,
             jsonb_build_object('saga', saga_id::text)
      FROM decided
    )
    SELECT (SELECT count(*) FROM decided)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}

/** A suggestion in the export of its author: the saga, the work and the note, never the decision. */
export type ExportedSuggestion = {
  saga: string;
  work: string;
  note: string | null;
  createdAt: string;
};

/**
 * Every suggestion the person sent (SAG-93), oldest first: the address of the saga, the work and
 * the note as they wrote them. Like the custom titles (ADR-071), never the decision of a moderator.
 */
export async function suggestionsForExport(
  db: ProfileDb,
  userId: string,
): Promise<ExportedSuggestion[]> {
  const { rows } = (await db.execute(sql`
    SELECT s.slug, ss.work, ss.note, ss.created_at
    FROM saga_suggestions ss JOIN sagas s ON s.id = ss.saga_id
    WHERE ss.author_id = ${userId}::uuid
    ORDER BY ss.created_at, ss.id
  `)) as { rows: Record<string, unknown>[] };
  return rows.map((row) => ({
    saga: String(row.slug),
    work: String(row.work),
    note: row.note === null ? null : String(row.note),
    createdAt: asDate(row.created_at).toISOString(),
  }));
}
