import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type {
  JournalEntry,
  MigrationSet,
} from "../server/migrations/migration-files";

/** The journal and the SQL files of a `drizzle/` folder. */
export function readSet(folder: string): MigrationSet {
  const journal = JSON.parse(
    readFileSync(join(folder, "meta", "_journal.json"), "utf8"),
  ) as { entries: JournalEntry[] };
  const sql: Record<string, string> = {};
  for (const name of readdirSync(folder)) {
    if (name.endsWith(".sql")) {
      sql[name.slice(0, -4)] = readFileSync(join(folder, name), "utf8");
    }
  }
  return { entries: journal.entries, sql };
}
