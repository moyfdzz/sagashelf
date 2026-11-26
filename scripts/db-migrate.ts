// `npm run db:migrate` (SAG-204): drizzle-kit behind a check of where it is about to write. The
// rules are in `server/migrations/migrate-guard.ts`. The migration workflow does not use this: it
// has checks of its own and calls drizzle-kit itself (ADR-066).
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

import pg from "pg";

import { localDatabaseUrl } from "../server/migrations/database-target";
import { guardedMigrate } from "../server/migrations/migrate-guard";
import {
  appliedProblems,
  pendingEntries,
  type MigrationSet,
} from "../server/migrations/migration-files";

import { appliedRows, newestApplied } from "./applied-migrations";
import { readSet } from "./read-migration-set";

async function readState(url: string, set: MigrationSet) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const rows = await appliedRows(client);
    return {
      problems: appliedProblems(set, rows),
      pending: pendingEntries(set.entries, newestApplied(rows)).map(
        (entry) => entry.tag,
      ),
    };
  } finally {
    await client.end();
  }
}

// A closed input (Ctrl+C, end of file) is an empty answer, which cancels.
function ask(question: string): Promise<string> {
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    reader.once("close", () => {
      resolve("");
    });
    reader.question(question, (answer) => {
      resolve(answer);
      reader.close();
    });
  });
}

// drizzle-kit gets the address that was checked, so a `.env` file cannot replace it.
function migrate(url: string): number {
  const run = spawnSync(
    process.execPath,
    ["node_modules/drizzle-kit/bin.cjs", "migrate"],
    { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } },
  );
  return run.status ?? 1;
}

if (process.argv.length > 2) {
  // An argument such as `--config` could send drizzle-kit somewhere that was not checked.
  console.error(
    "db:migrate takes no arguments: the database is the one of DATABASE_URL",
  );
  process.exitCode = 1;
} else {
  // Read first, outside the check of the database: a broken journal shows its own error.
  const set = readSet("drizzle");
  process.exitCode = await guardedMigrate(
    // An empty variable is the same as none: the local database.
    process.env.DATABASE_URL || localDatabaseUrl,
    {
      say: (line) => {
        console.log(line);
      },
      canAsk: process.stdin.isTTY && process.stdout.isTTY,
      readState: (url) => readState(url, set),
      ask,
      migrate,
    },
  );
}
