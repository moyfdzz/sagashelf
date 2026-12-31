import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "../server/db/schema";

import { insertSyntheticData } from "./seed-data";

/**
 * The staging seed runs only on a database with this exact name. Staging gets a database of its
 * own with this name on its Neon branch (ADR-065), and production's is never called this, so a
 * wrong connection string is refused before anything is written.
 */
export const stagingDatabaseName = "sagashelf_staging";

/**
 * Refuses unless the owner typed the staging database name and the connection really points at
 * it. Checked twice: the name in the connection string before connecting, and `current_database()`
 * after, so neither a typo nor a proxy that renames the database gets through. Messages never
 * include the connection string.
 */
export function assertStagingTarget(target: {
  typed: string | undefined;
  inUrl: string;
  connected?: string;
}) {
  if (target.typed !== stagingDatabaseName) {
    throw new Error(
      `Type the staging database name to confirm: npm run db:seed:staging -- ${stagingDatabaseName}`,
    );
  }
  if (target.inUrl !== stagingDatabaseName) {
    throw new Error(
      `Refusing: DATABASE_URL does not name the database ${stagingDatabaseName}`,
    );
  }
  if (
    target.connected !== undefined &&
    target.connected !== stagingDatabaseName
  ) {
    throw new Error(
      `Refusing: the server says this database is not ${stagingDatabaseName}`,
    );
  }
}

/**
 * The database name in a connection string, without reading anything else from it. A string that
 * does not parse is refused with a message of our own: Node's `ERR_INVALID_URL` carries the whole
 * input, password included, and an uncaught error prints it.
 */
export function databaseNameInUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("DATABASE_URL is not a valid connection string");
  }
  return decodeURIComponent(parsed.pathname.replace(/^\//, ""));
}

/**
 * Puts the synthetic world back and keeps the people who signed up. Their `users` rows come from
 * the Clerk webhook, and a signed-in person without a row gets a 403, so `users` is never
 * truncated: every other table of `public` is emptied, the made-up people (`seed_` Clerk ids) are
 * deleted, the daily and hourly counters of the people kept start again (they counted work the reset
 * removed), and the synthetic data is inserted again. One transaction, so a failure changes nothing.
 * The migrations table lives in the schema `drizzle` and is not touched.
 */
export async function resetStagingData(
  db: NodePgDatabase<typeof schema>,
): Promise<string> {
  return db.transaction(async (tx) => {
    const tables = await tx.execute<{ name: string }>(
      sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'users' ORDER BY tablename`,
    );
    const names = tables.rows.map((row) => sql.identifier(row.name));
    // `users` references no other table, so the cascade cannot reach it.
    await tx.execute(
      sql`TRUNCATE ${sql.join(names, sql`, `)} RESTART IDENTITY CASCADE`,
    );
    await tx.execute(
      sql`DELETE FROM users WHERE starts_with(clerk_id, 'seed_')`,
    );
    await tx.execute(
      sql`UPDATE users SET avatar_uploads_day = NULL, avatar_uploads_count = 0, title_fetches_day = NULL, title_fetches_count = 0, imports_day = NULL, imports_count = 0, import_busy_until = NULL, import_served_at = NULL, reviews_hour_start = NULL, reviews_hour_count = 0, reviews_imported_at = NULL, username_changed_at = NULL`,
    );
    return insertSyntheticData(tx);
  });
}
