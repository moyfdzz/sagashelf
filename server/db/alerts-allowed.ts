import { sql } from "drizzle-orm";

/**
 * Whether the account of a row of `users` (by its alias in the query) may still be sent alerts: not
 * suspended and not banned (SAG-168, ADR-040). A restricted person cannot open the app, so an alert
 * would wait in an inbox they cannot read, and a Discord message would keep working for an account
 * the app has blocked. Written once for the job that queues the alerts and the one that delivers them.
 */
export const alertsAllowedSql = (alias: string) =>
  sql`${sql.raw(alias)}.moderation_status = 'active'`;
