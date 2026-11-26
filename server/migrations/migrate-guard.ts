import {
  databaseTarget,
  isLocalTarget,
  type DatabaseTarget,
} from "./database-target";

/**
 * The check in front of `npm run db:migrate` (SAG-204): a local database is migrated at once; any
 * other one only after the person reads what is about to change and types its name. The steps that
 * touch a database or a terminal come from `scripts/db-migrate.ts`, so a test reads every path.
 */
export type MigrateSteps = {
  say: (line: string) => void;
  /** Whether a person can be asked: false in a pipe, a script or CI. */
  canAsk: boolean;
  /** Reads, never writes: why the database disagrees with `drizzle/`, and what is still to run. */
  readState: (url: string) => Promise<{
    problems: string[];
    pending: string[];
  }>;
  ask: (question: string) => Promise<string>;
  /** Runs drizzle-kit against exactly this address and returns its exit code. */
  migrate: (url: string) => number;
};

const nothingChanged = "Nothing was changed.";

// A code of Node or Postgres, such as ENOTFOUND, 28P01 (password) or 42501 (permission).
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
    ? ` Error code: ${code}.`
    : "";
}

export async function guardedMigrate(
  url: string,
  steps: MigrateSteps,
): Promise<number> {
  let target: DatabaseTarget;
  try {
    target = databaseTarget(url);
  } catch (error) {
    steps.say(error instanceof Error ? error.message : "Invalid DATABASE_URL");
    steps.say(nothingChanged);
    return 1;
  }
  if (isLocalTarget(target)) {
    // Said out loud: somebody whose variable stayed empty must not take this for a remote one.
    steps.say(
      `Migrating the LOCAL database ${target.database} on ${target.host}.`,
    );
    return steps.migrate(url);
  }

  steps.say("This is NOT a local database.");
  steps.say(`  Host:     ${target.host}`);
  steps.say(`  Database: ${target.database}`);

  let state: Awaited<ReturnType<MigrateSteps["readState"]>>;
  try {
    state = await steps.readState(url);
  } catch (error) {
    // The driver's message is not repeated (it can name the user and the host), only its code.
    steps.say(
      `Could not read the database (check DATABASE_URL).${errorCode(error)}`,
    );
    steps.say(nothingChanged);
    return 1;
  }
  if (state.problems.length > 0) {
    for (const problem of state.problems) steps.say(`- ${problem}`);
    steps.say(
      "The migrations this database already has do not match drizzle/. Check the branch (docs/migrations.md).",
    );
    steps.say(nothingChanged);
    return 1;
  }
  if (state.pending.length === 0) {
    steps.say("No migration is pending.");
    steps.say(nothingChanged);
    return 0;
  }
  steps.say(`Migrations to apply (${String(state.pending.length)}):`);
  for (const tag of state.pending) steps.say(`  ${tag}`);

  if (!steps.canAsk) {
    steps.say(
      "A database that is not local needs a typed confirmation, and this terminal cannot ask for it.",
    );
    steps.say(nothingChanged);
    return 1;
  }
  const typed = await steps.ask(
    "Type the name of the database to apply them (anything else cancels): ",
  );
  if (typed.trim() !== target.database) {
    steps.say("That is not the name of this database.");
    steps.say(nothingChanged);
    return 1;
  }
  return steps.migrate(url);
}
