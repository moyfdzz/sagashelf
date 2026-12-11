import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";

/** How long the record of each try is kept, also after the account is erased (ADR-038). */
const pictureUploadRetentionDays = 90;

/**
 * How long a confirmed case of minors keeps the records of the account, from the confirmation
 * (SAG-330, ADR-086): the year Cloudflare names for the records of a case it reports.
 */
const heldCaseMonths = 12;

/**
 * A data-modifying CTE body that holds every record of the people `targetIds` selects (a subquery
 * of ids) for a year from now. A second confirmation only makes the hold longer: `GREATEST`
 * skips a null, so a row with no hold takes the new time. It returns one row per record held.
 */
export function holdUploadsSql(targetIds: SQL): SQL {
  return sql`
    UPDATE picture_uploads
    SET held_until = GREATEST(held_until, now() + make_interval(months => ${heldCaseMonths}::int))
    WHERE user_id IN (${targetIds})
    RETURNING held_until`;
}

type PictureUploadRecord = {
  userId: string;
  sha256: string;
  result: "allowed" | "rejected" | "unavailable";
  scores: Record<string, number> | null;
  ipAddress: string | null;
};

/** Writes the record of one try. Nothing is published unless this succeeded. */
export async function recordPictureUpload(
  db: SqlExecutor,
  record: PictureUploadRecord,
): Promise<void> {
  const { userId, sha256, result, scores, ipAddress } = record;
  await db.execute(sql`
    INSERT INTO picture_uploads (user_id, sha256, result, scores, ip_address)
    VALUES (
      ${userId}::uuid, ${sha256}, ${result},
      ${scores === null ? null : JSON.stringify(scores)}::jsonb,
      ${ipAddress}
    )
  `);
}

/** Deletes what is past its time and not held. It is one statement, in a job of the crons. */
export async function prunePictureUploads(db: SqlExecutor): Promise<number> {
  const { rows } = await db.execute(sql`
    WITH deleted AS (
      DELETE FROM picture_uploads
      WHERE created_at < now() - make_interval(days => ${pictureUploadRetentionDays}::int)
        AND (held_until IS NULL OR held_until <= now())
      RETURNING 1
    )
    SELECT count(*)::int AS deleted FROM deleted
  `);
  return Number(rows[0]?.deleted ?? 0);
}

/** The hash of a file, in hexadecimal: what identifies the file without keeping it. */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
