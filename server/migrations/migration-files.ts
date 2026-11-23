import { createHash } from "node:crypto";

/**
 * The rules of the migration workflow (SAG-267, ADR-066), kept free of files and databases so a
 * unit test reads every one. `scripts/migration-report.ts` feeds them the files of `drizzle/` and
 * what the database says; `.github/workflows/migrate.yml` runs that script.
 */

export type JournalEntry = { idx: number; when: number; tag: string };

/** The journal of `drizzle/meta/_journal.json` and the SQL of each tag. */
export type MigrationSet = {
  entries: JournalEntry[];
  sql: Record<string, string | undefined>;
};

/** SHA-256 of a migration file, with Windows line endings read as Unix ones. */
export function migrationHash(sql: string): string {
  return sha256(sql.replace(/\r\n/g, "\n"));
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Why `next` is not `base` plus new migrations at the end. Every migration of `base` (the files on
 * `main`, which are applied before the merge) must keep its place, tag, timestamp and SQL: an
 * applied migration is never edited, and drizzle-kit would not run a changed one again anyway.
 */
export function frozenProblems(
  base: MigrationSet,
  next: MigrationSet,
): string[] {
  const problems: string[] = [];
  base.entries.forEach((entry, index) => {
    const other = next.entries[index];
    if (other?.tag !== entry.tag || other.when !== entry.when) {
      problems.push(
        `${entry.tag} is no longer number ${String(index)} of the journal, or its timestamp changed`,
      );
      return;
    }
    const before = base.sql[entry.tag];
    const after = next.sql[entry.tag];
    if (
      before === undefined ||
      after === undefined ||
      migrationHash(before) !== migrationHash(after)
    ) {
      problems.push(`${entry.tag}.sql changed or is missing`);
    }
  });
  for (const entry of next.entries.slice(base.entries.length)) {
    if (next.sql[entry.tag] === undefined) {
      problems.push(`${entry.tag}.sql is in the journal but not in drizzle/`);
    }
  }
  const last = base.entries.at(-1);
  for (const entry of next.entries.slice(base.entries.length)) {
    if (last && entry.when <= last.when) {
      problems.push(
        `${entry.tag} is older than ${last.tag}: drizzle-kit would skip it`,
      );
    }
  }
  return problems;
}

/** The migrations of `next` that `base` does not have. */
export function newEntries(
  base: MigrationSet,
  next: MigrationSet,
): JournalEntry[] {
  return next.entries.slice(base.entries.length);
}

/**
 * What drizzle-kit will run: it reads the newest `created_at` of `drizzle.__drizzle_migrations`
 * and applies every journal entry with a later `when` (null: the table is empty or missing).
 */
export function pendingEntries(
  entries: JournalEntry[],
  lastAppliedMillis: number | null,
): JournalEntry[] {
  return lastAppliedMillis === null
    ? entries
    : entries.filter((entry) => entry.when > lastAppliedMillis);
}

/** The tag of the newest applied migration, or why it cannot be named. */
export function lastAppliedTag(
  entries: JournalEntry[],
  lastAppliedMillis: number | null,
): string {
  if (lastAppliedMillis === null) return "none";
  return (
    entries.find((entry) => entry.when === lastAppliedMillis)?.tag ??
    `unknown (created_at ${String(lastAppliedMillis)} is not in this journal)`
  );
}

/** A row of `drizzle.__drizzle_migrations`: the SHA-256 drizzle-kit stored and the `when`. */
export type AppliedRow = { hash: string; createdAt: number };

/**
 * Why the migrations a database already has disagree with this `drizzle/`. drizzle-kit compares
 * only the newest `created_at`, so it says nothing when the database has a migration this folder
 * does not know (another branch's, applied to staging and never merged: drizzle-kit would then skip
 * an older new one) or when a file changed after it was applied (it is never run again). Either
 * way the schemas of staging and production would drift apart in silence, so the run stops.
 */
export function appliedProblems(
  set: MigrationSet,
  rows: AppliedRow[],
): string[] {
  const problems: string[] = [];
  for (const row of rows) {
    const entry = set.entries.find((item) => item.when === row.createdAt);
    const sql = entry && set.sql[entry.tag];
    if (!entry || sql === undefined) {
      problems.push(
        `the database has a migration this drizzle/ does not (created_at ${String(row.createdAt)}): another branch's migration was applied here`,
      );
    } else if (
      // drizzle-kit hashes the file as read: a checkout with Windows line endings stores that hash.
      migrationHash(sql) !== row.hash &&
      sha256(sql.replace(/\r?\n/g, "\r\n")) !== row.hash
    ) {
      problems.push(
        `${entry.tag}.sql changed after it was applied here: an applied migration is never edited, write a new one`,
      );
    }
  }
  return problems;
}

// Words that change or delete data, or rewrite a column. `ON DELETE` and `ON UPDATE` of a foreign
// key are removed first, since they change nothing when the migration runs.
const destructivePatterns: [string, RegExp][] = [
  ["DROP", /\bDROP\b/i],
  ["DELETE", /\bDELETE\b/i],
  ["UPDATE", /\bUPDATE\b/i],
  ["TRUNCATE", /\bTRUNCATE\b/i],
  ["MERGE", /\bMERGE\b/i],
  [
    "ALTER ... TYPE",
    /\bALTER\s+COLUMN\s+("[^"]+"|\S+)\s+(SET\s+DATA\s+)?TYPE\b/i,
  ],
];

// Read left to right, so a `--` inside a string or a block comment, or a `/*` inside a string,
// does not hide the statements after it. A doubled quote inside a string ('it''s') reads as two
// strings side by side, which is the same.
const stringOrComment = /'[^']*'|\/\*[\s\S]*?\*\/|--[^\n]*/g;

/**
 * The destructive words in a migration, for the snapshot rule (`docs/backups.md`): the production
 * job refuses to run one unless the person who started the workflow says a Neon snapshot was
 * taken. Comments and string values are not read. It errs on the side of asking: `DROP DEFAULT`,
 * or a word inside the body of a function (`$$ ... $$`), also counts.
 */
export function destructiveWords(sql: string): string[] {
  const code = sql
    .replace(stringOrComment, (match) => (match.startsWith("'") ? "''" : " "))
    .replace(/\bON\s+(DELETE|UPDATE)\b/gi, " ");
  return destructivePatterns
    .filter(([, pattern]) => pattern.test(code))
    .map(([word]) => word);
}

/**
 * Why the committed hashes (`drizzle/applied-sha256.json`) and the files disagree. Every migration
 * file has its hash there; a new migration adds its line in the pull request that adds the file,
 * and the line of an applied migration never changes.
 */
export function manifestProblems(
  manifest: Record<string, string>,
  files: Record<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [name, sql] of Object.entries(files)) {
    const hash = migrationHash(sql);
    const kept = manifest[name];
    if (kept === undefined) {
      problems.push(
        `${name} has no hash: add "${name}": "${hash}" to drizzle/applied-sha256.json`,
      );
    } else if (kept !== hash) {
      problems.push(
        `${name} changed (hash ${hash}). An applied migration is never edited: write a new one`,
      );
    }
  }
  for (const name of Object.keys(manifest)) {
    if (!(name in files)) problems.push(`${name} is listed but missing`);
  }
  return problems;
}

/** Markdown for the job summary: each migration with its SQL, so it is read before approving. */
export function migrationsMarkdown(
  title: string,
  entries: JournalEntry[],
  sql: Record<string, string | undefined>,
): string {
  if (entries.length === 0) return `### ${title}\n\nNone.\n`;
  const blocks = entries.map((entry) => {
    const text = sql[entry.tag] ?? "";
    const words = destructiveWords(text);
    const note =
      words.length > 0 ? ` (changes or deletes data: ${words.join(", ")})` : "";
    return `#### ${entry.tag}${note}\n\n~~~~sql\n${text.trimEnd()}\n~~~~\n`;
  });
  return `### ${title}\n\n${blocks.join("\n")}`;
}
