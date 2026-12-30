import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

import type { ProfileUpdate } from "../account/profile-schema";
import * as schema from "./schema";

const { users } = schema;

/** Neon (HTTP) in the Worker and `pg` in the tests both fit: only plain queries are used. */
export type ProfileDb = PgDatabase<PgQueryResultHKT, typeof schema>;

/** What the settings page shows and edits. Never the role, the Clerk id or the email. */
type Profile = {
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  hasOwnPicture: boolean;
  bio: string | null;
  locale: "es" | "en";
  privacy: "public" | "friends" | "private";
  timeZone: string | null;
  /**
   * What the five fields of the profile form hold, as one short text (`versionSql`). A new picture
   * or username leaves it as it is.
   */
  version: string;
};

// The same expression is read (`version`) and compared (`updateProfile`), so both stay in step.
// Only the fields the form writes: a picture or a username changed meanwhile is no conflict
// (SAG-365). A row keeps an empty text apart from no value, so two different profiles never
// give the same text.
const versionSql = sql<string>`md5(ROW(${users.displayName}, ${users.bio}, ${users.locale}, ${users.privacy}, ${users.timeZone})::text)`;

const profileColumns = {
  username: users.username,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
  hasOwnPicture: users.hasOwnPicture,
  bio: users.bio,
  locale: users.locale,
  privacy: users.privacy,
  timeZone: users.timeZone,
  version: versionSql,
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
  version: string;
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
 * `saved`: the profile after the change. `conflict`: the profile changed after the form was drawn,
 * so nothing was written; `profile` is what it holds now.
 */
type ProfileResult = { outcome: "saved" | "conflict"; profile: Profile };

/**
 * Changes only the fields that were sent, on the row of `userId` and nothing else. The id comes
 * from the verified session and never from the request, and the schema that built `update`
 * cannot carry a role, a Clerk id or an email. A field sent as `null` is cleared.
 * Written only if the profile still has the `version` the form was drawn with, in the same
 * statement (SAG-365): a form left open in another tab cannot bring back an old privacy level.
 * The version is not optional on purpose, as in `saveEntry`.
 * Null when the account does not exist or was deleted.
 */
export async function updateProfile(
  db: ProfileDb,
  userId: string,
  update: ProfileUpdate,
  version: string,
): Promise<ProfileResult | null> {
  const changes: Partial<typeof users.$inferInsert> = {};
  if (update.displayName !== undefined)
    changes.displayName = update.displayName;
  if (update.bio !== undefined) changes.bio = update.bio;
  if (update.locale !== undefined) changes.locale = update.locale;
  if (update.privacy !== undefined) changes.privacy = update.privacy;
  if (update.timeZone !== undefined) changes.timeZone = update.timeZone;

  if (Object.keys(changes).length > 0) {
    const [row] = await db
      .update(users)
      .set(changes)
      .where(and(isActive(userId), eq(versionSql, version)))
      .returning(profileColumns);
    if (row) return { outcome: "saved", profile: asProfile(row) };
  }
  // Nothing was written: nothing was sent, the account is gone or the profile changed. Only the
  // answer depends on this second read, never the write.
  const now = await getProfile(db, userId);
  if (!now) return null;
  const unchanged = Object.keys(changes).length === 0;
  return { outcome: unchanged ? "saved" : "conflict", profile: now };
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
