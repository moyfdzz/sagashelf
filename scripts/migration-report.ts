// The steps of `.github/workflows/migrate.yml` that read `drizzle/` and the database (SAG-267,
// ADR-066). The rules are in `server/migrations/migration-files.ts`; this file only reads and
// writes. It never prints the connection string, and a failed connection is reported without the
// driver's message (which can name the host).
//
//   tsx scripts/migration-report.ts plan <folder with main's drizzle/>
//     No database. Fails when a migration of main changed; lists the new ones with their SQL.
//   tsx scripts/migration-report.ts pending --expect-database <name> | --refuse-database <name>
//     [--require-snapshot]   Reads DATABASE_URL. Checks the database and the role, lists what
//     drizzle-kit will run, and fails on a destructive one unless SNAPSHOT_TAKEN is "true".
//   tsx scripts/migration-report.ts applied
//     Reads DATABASE_URL. Prints the newest applied migration.
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";

import {
  appliedProblems,
  destructiveWords,
  frozenProblems,
  lastAppliedTag,
  migrationsMarkdown,
  newEntries,
  pendingEntries,
  type AppliedRow,
  type JournalEntry,
  type MigrationSet,
} from "../server/migrations/migration-files";

function readSet(folder: string): MigrationSet {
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

function summary(markdown: string) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
  console.log(markdown);
}

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function connect(): Promise<pg.Client> {
  const url = process.env.DATABASE_URL;
  if (!url)
    fail(
      "DATABASE_URL is empty: the environment has no secret MIGRATION_DATABASE_URL",
    );
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch {
    fail(
      "Could not connect to the database (check the secret MIGRATION_DATABASE_URL of this environment)",
    );
  }
  return client;
}

// Every migration drizzle-kit recorded (none when the table does not exist yet).
async function appliedRows(client: pg.Client): Promise<AppliedRow[]> {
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

function newest(rows: AppliedRow[]): number | null {
  return rows.length === 0
    ? null
    : Math.max(...rows.map((row) => row.createdAt));
}

function plan(baseFolder: string) {
  const base = readSet(baseFolder);
  const next = readSet("drizzle");
  const problems = frozenProblems(base, next);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    fail(
      "A migration of main changed. An applied migration is never edited: write a new one",
    );
  }
  summary(
    migrationsMarkdown(
      "Migrations this run adds to main's",
      newEntries(base, next),
      next.sql,
    ),
  );
}

async function pending() {
  const expected = flag("--expect-database");
  const refused = flag("--refuse-database");
  if (!expected && !refused) fail("Say --expect-database or --refuse-database");
  const set = readSet("drizzle");
  const client = await connect();
  try {
    const who = await client.query<{
      database: string;
      role: string;
      others: string;
    }>(
      `select current_database() as database, current_user as role,
         (select count(*) from pg_tables
           where schemaname = 'public' and tableowner <> current_user)::text as others`,
    );
    const facts = who.rows[0];
    if (!facts) fail("The database did not answer who it is");
    if (expected && facts.database !== expected) {
      fail(
        `This secret opens ${facts.database}, not ${expected}: stopping before any change`,
      );
    }
    if (refused && facts.database === refused) {
      fail(`This secret opens ${refused}, which this job must never change`);
    }
    // Tables made by another role would not be readable by the app or the backup (ADR-066).
    if (facts.others !== "0") {
      fail(
        `${facts.others} tables of public belong to another role than ${facts.role}: the migration role is set up wrong (docs/migrations.md)`,
      );
    }
    const rows = await appliedRows(client);
    const applied = appliedProblems(set, rows);
    if (applied.length > 0) {
      for (const problem of applied) console.error(`::error::${problem}`);
      fail(
        "The migrations this database already has do not match drizzle/: stopping before any change (docs/migrations.md)",
      );
    }
    const last = newest(rows);
    const waiting = pendingEntries(set.entries, last);
    summary(
      `Database \`${facts.database}\`, role \`${facts.role}\`, newest applied migration \`${lastAppliedTag(set.entries, last)}\`.\n`,
    );
    summary(migrationsMarkdown("Migrations to apply now", waiting, set.sql));
    const destructive = waiting.filter(
      (entry) => destructiveWords(set.sql[entry.tag] ?? "").length > 0,
    );
    if (
      process.argv.includes("--require-snapshot") &&
      destructive.length > 0 &&
      process.env.SNAPSHOT_TAKEN !== "true"
    ) {
      fail(
        `${destructive.map((entry) => entry.tag).join(", ")} changes or deletes data: take a Neon snapshot of production (docs/backups.md) and run again with "snapshot taken" ticked`,
      );
    }
  } finally {
    await client.end();
  }
}

async function applied() {
  const set = readSet("drizzle");
  const client = await connect();
  try {
    const last = newest(await appliedRows(client));
    summary(
      `Newest applied migration now: \`${lastAppliedTag(set.entries, last)}\`.\n`,
    );
  } finally {
    await client.end();
  }
}

const command = process.argv[2];
if (command === "plan") {
  const folder = process.argv[3];
  if (!folder || !existsSync(folder))
    fail("Give the folder with main's drizzle/");
  plan(folder);
} else if (command === "pending") {
  await pending();
} else if (command === "applied") {
  await applied();
} else {
  fail("Use plan, pending or applied");
}
