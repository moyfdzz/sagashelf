import pg from "pg";

/**
 * Which database a connection string opens, for the commands that write to it from a terminal
 * (`db:migrate`, `db:seed`, the integration tests). Node only: the Worker never imports this.
 */

/** The Docker database of `npm run db:up`, used when `DATABASE_URL` is not set. */
export const localDatabaseUrl = "postgres://sagashelf@127.0.0.1:5432/sagashelf";

export type DatabaseTarget = { host: string; database: string };

// `pg` gives an IPv6 host without its brackets.
const localHosts = new Set(["127.0.0.1", "localhost", "::1"]);

const hostCharacters = /^[A-Za-z0-9._:-]+$/;
const databaseCharacters = /^[A-Za-z0-9_-]+$/;

/**
 * The host and database `pg` (and so drizzle-kit) will really use, read without connecting: a
 * `?host=` in the address wins over the host written before it. Both are safe to print. A string
 * that could put part of a password in either of them is refused with a message of our own, which
 * never includes the string: for example Neon's `psql '...'` line, or a password with a `/` that
 * was not encoded.
 */
export function databaseTarget(url: string): DatabaseTarget {
  const invalid = new Error(
    "DATABASE_URL is not a valid connection string: it must look like postgresql://user:password@host/database, with the special characters of the password encoded",
  );
  if (!/^postgres(ql)?:\/\//i.test(url)) throw invalid;
  let client: pg.Client;
  try {
    const parts = new URL(url);
    // An `@` after the host means the password broke the address: what reads as the host or the
    // database could be a piece of it.
    if (
      `${parts.pathname}${parts.search}${parts.hash}`.includes("@") ||
      // Without a name, `pg` would use the user's, which was never meant to be shown or typed.
      parts.pathname.length < 2
    ) {
      throw invalid;
    }
    client = new pg.Client({ connectionString: url });
  } catch {
    throw invalid;
  }
  const { host, database } = client;
  if (
    !hostCharacters.test(host) ||
    !database ||
    !databaseCharacters.test(database)
  ) {
    throw invalid;
  }
  return { host, database };
}

/** Whether the database is on this computer. */
export function isLocalTarget(target: DatabaseTarget): boolean {
  return localHosts.has(target.host);
}
