import { sql } from "drizzle-orm";

import type { CustomKind } from "../custom/schema";
import type { SqlExecutor } from "./clerk-sync";
import { asDate } from "./dates";
import { sharedTitleSql } from "./titles";

/**
 * The queue of suggested custom titles (SAG-19), for the administration only: it reads every
 * person's titles, which is the point of the queue. A person's own titles are `custom-entries.ts`.
 */

/** A suggested title waiting for a moderator, as the queue shows it. */
export type PendingCustomEntry = {
  mediaId: string;
  title: string;
  kind: CustomKind;
  year: number | null;
  username: string;
  createdAt: Date;
  /** What the moderator read: a decision is refused if the owner changed it since (`decideCustomEntry`). */
  version: string;
};

// The same expression is read and compared, so a decision applies to the text that was shown.
const versionSql = sql`(ce.updated_at AT TIME ZONE 'UTC')::text`;

/** How many suggested titles one page of the queue shows, oldest first. */
export const customQueuePageSize = 25;

/**
 * The suggested titles that wait for a decision, oldest first, one row more than a page so the
 * caller knows whether there is a next one. For the administration only: it reads every person's
 * titles, which is the point of the queue. An erased owner's titles are gone with the account.
 */
export async function listPendingCustomEntries(
  db: SqlExecutor,
  limit: number,
  offset: number,
): Promise<PendingCustomEntry[]> {
  const { rows } = await db.execute(sql`
    SELECT m.id AS media_id, m.title, ce.kind::text AS kind, m.year, u.username::text AS username,
           ce.created_at, ${versionSql} AS version
    FROM custom_entries ce
    JOIN media_items m ON m.id = ce.media_id
    JOIN users u ON u.id = ce.owner_id
    WHERE NOT ${sharedTitleSql("m")}
      AND ce.moderation_state = 'pending' AND ce.visibility = 'public'
    ORDER BY ce.created_at, ce.id
    LIMIT ${limit}::int OFFSET ${offset}::int
  `);
  return rows.map((row) => ({
    mediaId: String(row.media_id),
    title: String(row.title),
    kind: String(row.kind) as CustomKind,
    year: row.year === null ? null : Number(row.year),
    username: String(row.username),
    createdAt: asDate(row.created_at),
    version: String(row.version),
  }));
}

export type CustomDecision = "approve" | "reject";

// Each decision as SQL words (never a bound boolean): its state, what it does to the visibility
// (a rejected title is private again, agreed with the owner), and the name in the audit log.
const decisions = {
  approve: {
    state: sql`'approved'::moderation_state`,
    visibility: sql`ce.visibility`,
    action: sql`'custom_entry.approved'`,
  },
  reject: {
    state: sql`'rejected'::moderation_state`,
    visibility: sql`'private'::privacy_level`,
    action: sql`'custom_entry.rejected'`,
  },
} as const;

/**
 * Approves or rejects a suggested title and writes the audit entry in the same statement, as the
 * administrator of the session. Only a title still suggested and waiting, and still the text the
 * moderator read (`version`): if its owner changed it since, nothing happens and the queue shows
 * the new text. Returns false when nothing changed.
 */
export async function decideCustomEntry(
  db: SqlExecutor,
  actorId: string,
  mediaId: string,
  version: string,
  decision: CustomDecision,
): Promise<boolean> {
  const chosen = decisions[decision];
  const { rows } = await db.execute(sql`
    WITH done AS (
      UPDATE custom_entries ce SET moderation_state = ${chosen.state},
                                   visibility = ${chosen.visibility}, updated_at = now()
      WHERE ce.media_id = ${mediaId}::uuid AND ce.moderation_state = 'pending'
        AND ce.visibility = 'public' AND ${versionSql} = ${version}
      RETURNING ce.id, ce.kind::text AS kind
    ),
    logged AS (
      INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
      SELECT ${actorId}::uuid, ${chosen.action}, 'custom_entry', id, jsonb_build_object('kind', kind)
      FROM done
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM done)::int AS changed
  `);
  return Number(rows[0]?.changed) === 1;
}
