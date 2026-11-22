import { and, eq, isNull, sql } from "drizzle-orm";

import type { ProfileDb } from "./profile";
import { users } from "./schema/users";

/**
 * Turns adult material on or off for the person of the session (SAG-70, ADR-058). On stores the
 * moment it was turned on, which is when they confirmed they are 18 or older, and keeps it while it
 * stays on; off clears it, so turning it on again stores a new moment. Nothing else changes: their adult titles are hidden by the readers, never deleted, and
 * come back when it is turned on again. An erased account is never touched.
 */
export async function setAdultContent(
  db: ProfileDb,
  userId: string,
  on: boolean,
): Promise<void> {
  await db
    .update(users)
    .set({
      adultContentAt: on ? sql`coalesce(${users.adultContentAt}, now())` : null,
    })
    .where(and(eq(users.id, userId), isNull(users.deletedAt)));
}
