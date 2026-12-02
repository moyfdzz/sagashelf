import { and, eq, isNull, ne } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

import type { ProfileUpdate } from "../account/profile-schema";
import * as schema from "./schema";

const { users } = schema;

/** Neon (HTTP) in the Worker and `pg` in the tests both fit: only plain queries are used. */
export type ProfileDb = PgDatabase<PgQueryResultHKT, typeof schema>;

/** What the settings page shows and edits. Never the role, the Clerk id or the email. */
export type Profile = {
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  hasOwnPicture: boolean;
  bio: string | null;
  locale: "es" | "en";
  privacy: "public" | "friends" | "private";
  timeZone: string | null;
};

const profileColumns = {
  username: users.username,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
  hasOwnPicture: users.hasOwnPicture,
  bio: users.bio,
  locale: users.locale,
  privacy: users.privacy,
  timeZone: users.timeZone,
};

// A deleted account has no profile to show or change.
const isActive = (userId: string) =>
  and(eq(users.id, userId), isNull(users.deletedAt));

function asProfile(row: {
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  hasOwnPicture: boolean;
  bio: string | null;
  locale: string;
  privacy: Profile["privacy"];
  timeZone: string | null;
}): Profile {
  // The table's check constraint allows only these two languages.
  return { ...row, locale: row.locale === "en" ? "en" : "es" };
}

/** The profile of an active account, or null when it does not exist or was deleted. */
export async function getProfile(
  db: ProfileDb,
  userId: string,
): Promise<Profile | null> {
  const [row] = await db
    .select(profileColumns)
    .from(users)
    .where(isActive(userId))
    .limit(1);
  return row ? asProfile(row) : null;
}

/**
 * Changes only the fields that were sent, on the row of `userId` and nothing else. The id comes
 * from the verified session and never from the request, and the schema that built `update`
 * cannot carry a role, a Clerk id or an email. A field sent as `null` is cleared.
 * Returns the profile after the change, or null when the account does not exist or was deleted.
 */
export async function updateProfile(
  db: ProfileDb,
  userId: string,
  update: ProfileUpdate,
): Promise<Profile | null> {
  const changes: Partial<typeof users.$inferInsert> = {};
  if (update.displayName !== undefined)
    changes.displayName = update.displayName;
  if (update.bio !== undefined) changes.bio = update.bio;
  if (update.locale !== undefined) changes.locale = update.locale;
  if (update.privacy !== undefined) changes.privacy = update.privacy;
  if (update.timeZone !== undefined) changes.timeZone = update.timeZone;

  if (Object.keys(changes).length === 0) return getProfile(db, userId);

  const [row] = await db
    .update(users)
    .set(changes)
    .where(isActive(userId))
    .returning(profileColumns);
  return row ? asProfile(row) : null;
}

/**
 * Saves the language that the header switch chose as the language of the account, the one of the
 * episode alerts and the Discord messages (SAG-215). Only an active account, and only when the
 * language changes, so a click on the language already chosen writes nothing. True when it changed.
 */
export async function setLocale(
  db: ProfileDb,
  userId: string,
  locale: Profile["locale"],
): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ locale })
    .where(and(isActive(userId), ne(users.locale, locale)))
    .returning({ id: users.id });
  return rows.length > 0;
}
