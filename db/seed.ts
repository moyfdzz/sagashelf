import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "../server/db/schema";

import { insertSyntheticData } from "./seed-data";

// Synthetic data for local development. Nothing here is a real person: the emails use the
// reserved `.test` domain and the Clerk ids are made up.
const url =
  process.env.DATABASE_URL ?? "postgres://sagashelf@127.0.0.1:5432/sagashelf";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
  // The seed empties the tables first, so it only ever runs on this computer.
  throw new Error("The seed only runs against a local database");
}

const pool = new pg.Pool({ connectionString: url });
const db = drizzle(pool, { schema });

async function main() {
  await db.execute(
    sql`TRUNCATE users, media_items, sagas, outbox, processed_webhooks RESTART IDENTITY CASCADE`,
  );

  console.log(await insertSyntheticData(db));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
