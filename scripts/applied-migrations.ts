import type pg from "pg";

import type { AppliedRow } from "../server/migrations/migration-files";

/** Every migration drizzle-kit recorded (none when the table does not exist yet). */
export async function appliedRows(client: pg.Client): Promise<AppliedRow[]> {
  const table = await client.query<{ name: string | null }>(
    "select to_regclass('drizzle.__drizzle_migrations')::text as name",
  );
  if (table.rows[0]?.name == null) return [];
  const rows = await client.query<{ hash: string; created_at: string }>(
    "select hash, created_at::text from drizzle.__drizzle_migrations",
  );
  return rows.rows.map((row) => ({
    hash: row.hash,
    createdAt: Number(row.created_at),
  }));
}

/** The `when` of the newest applied migration, or null when there is none. */
export function newestApplied(rows: AppliedRow[]): number | null {
  return rows.length === 0
    ? null
    : Math.max(...rows.map((row) => row.createdAt));
}
