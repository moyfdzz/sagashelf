import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "../server/db/schema";
import {
  databaseTarget,
  isLocalTarget,
} from "../server/migrations/database-target";

// The default is the empty `sagashelf_test` database created by `npm run db:up`.
export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://sagashelf@127.0.0.1:5432/sagashelf_test";

/**
 * The tests drop and rebuild the whole schema. This refuses anything that is not a local
 * database whose name ends in `_test`, so a wrong variable can never wipe real data.
 * The message never includes the connection string.
 */
export function assertTestDatabase(url: string) {
  let safe = false;
  try {
    const target = databaseTarget(url);
    safe = isLocalTarget(target) && target.database.endsWith("_test");
  } catch {
    // An address it cannot read is refused below, naming the variable to look at.
  }
  if (!safe) {
    throw new Error(
      "Refusing to wipe a database that is not local and named *_test (check TEST_DATABASE_URL)",
    );
  }
}

export function createTestDb() {
  assertTestDatabase(testDatabaseUrl);
  const pool = new pg.Pool({ connectionString: testDatabaseUrl });
  return { db: drizzle(pool, { schema }), pool };
}
