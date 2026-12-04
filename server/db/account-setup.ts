import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";

/**
 * Where the account of a Clerk session stands here (SAG-317), for the page that a person with a
 * session but no account is sent to:
 * - `ready`: the account exists and is not erased (the webhook arrived meanwhile);
 * - `erased`: the account was erased, and the session has not ended yet;
 * - `username`: the webhook refused the username (reserved, or not a valid shape);
 * - `username`: also when the username already belongs to another account;
 * - `taken`: the username or the email belongs to another account, and the row does not say which
 *   (every refusal before SAG-317);
 * - `registered`: the email already belongs to another account;
 * - `email`: the email could not be used (not verified, or not a valid address);
 * - `pending`: nothing was refused, so the webhook has not arrived yet.
 */
export type AccountSetup =
  | "ready"
  | "erased"
  | "username"
  | "taken"
  | "registered"
  | "email"
  | "pending";

const byReason: Record<string, AccountSetup> = {
  reserved_username: "username",
  invalid_username: "username",
  username_taken: "username",
  email_taken: "registered",
  taken: "taken",
  no_verified_email: "email",
  invalid_email: "email",
};

/**
 * One statement: the account of the Clerk id, and the last refusal the webhook recorded for it
 * (`clerk.user_rejected` in the outbox, ADR-003). An account that exists wins over an older
 * refusal: a later event mirrored it.
 */
export async function accountSetupOf(
  db: SqlExecutor,
  clerkId: string,
): Promise<AccountSetup> {
  const { rows } = await db.execute(sql`
    SELECT
      (SELECT CASE WHEN deleted_at IS NULL THEN 'ready' ELSE 'erased' END
       FROM users WHERE clerk_id = ${clerkId}) AS account,
      (SELECT payload ->> 'reason' FROM outbox
       WHERE type = 'clerk.user_rejected' AND payload ->> 'clerkId' = ${clerkId}
       ORDER BY created_at DESC, id DESC
       LIMIT 1) AS reason
  `);
  const row = rows[0] ?? {};
  if (row.account === "ready" || row.account === "erased") return row.account;
  return byReason[String(row.reason)] ?? "pending";
}

/**
 * Whether any account here already has the username, the erased ones included (their name stays
 * taken until the erasure frees it). For a person who has no account yet, so there is no own id to
 * leave out, as `isUsernameTaken` does.
 */
export async function usernameInUse(
  db: SqlExecutor,
  username: string,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT 1 FROM users WHERE username = ${username} LIMIT 1
  `);
  return rows.length > 0;
}
