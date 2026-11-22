import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "../server/db/schema";

import {
  assertStagingTarget,
  databaseNameInUrl,
  resetStagingData,
} from "./staging-reset";

// The seed of the staging environment (SAG-268, ADR-065). The owner runs it from their own terminal
// with DATABASE_URL set only there, and types the database name as the argument:
//   npm run db:seed:staging -- sagashelf_staging
// It keeps the people who signed up on staging and replaces everything else with synthetic data.
const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL in this terminal first");
assertStagingTarget({ typed: process.argv[2], inUrl: databaseNameInUrl(url) });

const pool = new pg.Pool({ connectionString: url });
const db = drizzle(pool, { schema });

async function main() {
  const result = await db.execute<{ name: string }>(
    sql`SELECT current_database() AS name`,
  );
  assertStagingTarget({
    typed: process.argv[2],
    inUrl: databaseNameInUrl(url ?? ""),
    connected: result.rows[0]?.name,
  });
  console.log(await resetStagingData(db));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
