import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { claimDailyUnit, type DailyClaim } from "./daily-counter";

/** Each try costs a check by the moderation service, which has a monthly limit (ADR-037). */
export const avatarUploadsPerDay = 5;

type AvatarClaim = DailyClaim;

/**
 * Takes one of the uploads the person has today, before the moderation service is asked. It is one
 * statement that checks the count and adds to it, so requests sent together cannot pass the limit.
 * A try that fails afterwards is not given back: the check was already spent.
 */
export const claimAvatarUpload = (
  db: SqlExecutor,
  userId: string,
): Promise<AvatarClaim> =>
  claimDailyUnit(
    db,
    userId,
    { day: "avatar_uploads_day", count: "avatar_uploads_count" },
    avatarUploadsPerDay,
  );

/**
 * Writes the address of the picture here as soon as Clerk changed it, with the time Clerk gave to
 * the change, as `applyUsername` does. The `user.updated` event that follows finds nothing newer to
 * apply, and nothing happens if a newer event was already applied. A picture uploaded here (in R2)
 * stays: only removing it goes back to the one of Clerk (`clearStoredPicture`). Returns false when
 * the row did not change.
 */
export async function applyAvatar(
  db: SqlExecutor,
  userId: string,
  avatarUrl: string | null,
  hasOwnPicture: boolean,
  clerkUpdatedAt: Date,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    UPDATE users SET
      avatar_url = CASE WHEN picture_key IS NOT NULL THEN avatar_url
                        WHEN hidden_avatar_url IS NOT DISTINCT FROM ${avatarUrl}
                        THEN NULL ELSE ${avatarUrl} END,
      has_own_picture = CASE WHEN picture_key IS NOT NULL THEN has_own_picture
                             ELSE ${hasOwnPicture ? sql`TRUE` : sql`FALSE`} END,
      clerk_updated_at = ${clerkUpdatedAt.toISOString()}::timestamptz,
      updated_at = now()
    WHERE id = ${userId} AND deleted_at IS NULL
      AND clerk_updated_at <= ${clerkUpdatedAt.toISOString()}::timestamptz
    RETURNING 1
  `);
  return rows.length === 1;
}

/**
 * Whether the file `picture_key` names is the one a report hid (`hidden_avatar_url` is its address).
 * That file stays in R2 until the report is answered: an administrator must be able to restore it,
 * or keep it as a case (SAG-330). Only written once (ADR-084).
 */
const keyIsHiddenSql = sql`(hidden_avatar_url IS NOT NULL
  AND right(hidden_avatar_url, length(picture_key) + 1) = '/' || picture_key)`;

/** The files of R2 an account may hold: the picture it has now, and the address of a hidden one. */
export type PictureFiles = {
  pictureKey: string | null;
  hiddenUrl: string | null;
};

/** What the account of `clerkId` has in R2, read before an erasure forgets it. */
export async function findPictureFiles(
  db: SqlExecutor,
  clerkId: string,
): Promise<PictureFiles> {
  const { rows } = await db.execute(sql`
    SELECT picture_key, hidden_avatar_url FROM users WHERE clerk_id = ${clerkId}
  `);
  const row = rows[0] ?? {};
  return {
    pictureKey: typeof row.picture_key === "string" ? row.picture_key : null,
    hiddenUrl:
      typeof row.hidden_avatar_url === "string" ? row.hidden_avatar_url : null,
  };
}

/**
 * Shows a picture just saved in R2 (SAG-329). The file it replaces, if it was one of R2 too, is
 * given back to be deleted, unless a report hid it; it is read in the same statement, so two uploads
 * at once each delete the one they replaced. `applied` is false when the account is gone, and then
 * the new file is the one to delete.
 */
export async function applyStoredPicture(
  db: SqlExecutor,
  userId: string,
  key: string,
  url: string,
): Promise<{ applied: boolean; replacedKey: string | null }> {
  const { rows } = await db.execute(sql`
    WITH before AS (
      SELECT CASE WHEN ${keyIsHiddenSql} THEN NULL ELSE picture_key END AS picture_key
      FROM users WHERE id = ${userId} AND deleted_at IS NULL
    ),
    changed AS (
      UPDATE users SET
        avatar_url = ${url},
        picture_key = ${key},
        has_own_picture = TRUE,
        updated_at = now()
      WHERE id = ${userId} AND deleted_at IS NULL
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM changed)::int AS changed,
           (SELECT picture_key FROM before) AS replaced
  `);
  const row = rows[0] ?? {};
  return {
    applied: Number(row.changed) === 1,
    replacedKey: typeof row.replaced === "string" ? row.replaced : null,
  };
}

/** What Clerk says of its picture of a person: the address, whether it is theirs, and when. */
export type ClerkPictureChange = {
  avatarUrl: string | null;
  hasOwnPicture: boolean;
  updatedAt: Date;
};

/**
 * Takes away the picture `key` of R2 and shows the one Clerk has again, which an event of Clerk
 * would not bring back while `picture_key` is set. Only while that file is still the person's: a
 * newer upload is left alone. Answers `delete` when the file can go, `keep` when a report hid it (it
 * waits for the answer to the report), and null when nothing changed, and then the file must stay.
 */
export async function clearStoredPicture(
  db: SqlExecutor,
  userId: string,
  key: string,
  clerk: ClerkPictureChange,
): Promise<"delete" | "keep" | null> {
  const at = clerk.updatedAt.toISOString();
  const { rows } = await db.execute(sql`
    WITH before AS (
      SELECT ${keyIsHiddenSql} AS hidden
      FROM users WHERE id = ${userId} AND deleted_at IS NULL AND picture_key = ${key}
    ),
    changed AS (
      UPDATE users SET
        avatar_url = CASE WHEN hidden_avatar_url IS NOT DISTINCT FROM ${clerk.avatarUrl}
                          THEN NULL ELSE ${clerk.avatarUrl} END,
        picture_key = NULL,
        has_own_picture = ${clerk.hasOwnPicture ? sql`TRUE` : sql`FALSE`},
        clerk_updated_at = GREATEST(clerk_updated_at, ${at}::timestamptz),
        updated_at = now()
      WHERE id = ${userId} AND deleted_at IS NULL AND picture_key = ${key}
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM changed)::int AS changed,
           (SELECT hidden FROM before) AS hidden
  `);
  const row = rows[0] ?? {};
  if (Number(row.changed) !== 1) return null;
  return row.hidden === true ? "keep" : "delete";
}
