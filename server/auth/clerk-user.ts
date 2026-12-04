import { passesForTheSite } from "../account/impersonation";
import { erasedUsernamePrefix } from "../account/profile-values";
import { cleanLine } from "../http/form-text";
import { canonicalEmail } from "./canonical-email";

/**
 * Names a person may not take because they would look like the site, or collide with a path
 * (SAG-11). Clerk's free plan cannot block them at sign-up, so the webhook refuses to mirror an
 * account that has one. Compared in lower case, like the `citext` column. A name that would pass
 * for the site or its team, look-alikes included, is refused by `passesForTheSite` too (SAG-192).
 */
export const reservedUsernames: ReadonlySet<string> = new Set([
  "about",
  "account",
  "admin",
  "administrator",
  "api",
  "assets",
  "help",
  "library",
  "lists",
  "login",
  "logout",
  "me",
  "mod",
  "moderator",
  "null",
  "profile",
  "register",
  "root",
  "saga",
  "sagas",
  "sagashelf",
  "search",
  "settings",
  "sign-in",
  "sign-out",
  "sign-up",
  "signin",
  "signup",
  "static",
  "support",
  "system",
  "undefined",
  "user",
  "users",
  "webhooks",
  "www",
]);

/**
 * Whether a person may not take this username: a reserved name, one an erasure gives, or one that
 * would pass for the site or its team (SAG-192).
 */
export const isReservedUsername = (username: string): boolean => {
  const lower = username.toLowerCase();
  return (
    reservedUsernames.has(lower) ||
    lower.startsWith(erasedUsernamePrefix) ||
    passesForTheSite(username)
  );
};

export type RejectReason =
  | "reserved_username"
  | "invalid_username"
  | "no_verified_email"
  | "invalid_email";

/** The part of a Clerk user that the local `users` row mirrors. Never the role. */
type MirrorUser = {
  clerkId: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** Whether that is the person's own picture and not one Clerk generated. Null when not said. */
  hasOwnPicture: boolean | null;
  emailCanonical: string;
  locale: "es" | "en";
  /** The time Clerk gave to this version of the user. */
  at: Date;
};

export type ClerkOperation =
  | { kind: "upsert"; user: MirrorUser }
  | { kind: "delete"; clerkId: string; at: Date }
  | { kind: "reject"; clerkId: string; reason: RejectReason }
  | { kind: "ignore" };

// The fields of a Clerk webhook that are read here. Anything else is ignored on purpose.
type ClerkUserData = {
  id?: unknown;
  username?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  image_url?: unknown;
  has_image?: unknown;
  locale?: unknown;
  primary_email_address_id?: unknown;
  email_addresses?: unknown;
  updated_at?: unknown;
};

export type ClerkEventLike = {
  type: string;
  timestamp?: unknown;
  data: unknown;
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Clerk's own example event gives the event time in seconds and the user's times in
// milliseconds. Below this a number can only be seconds (it is January 1973 in milliseconds,
// and the year 5138 in seconds), so both are read correctly instead of one becoming 1970.
const secondsBelow = 100_000_000_000;

function epochToDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const date = new Date(value < secondsBelow ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function httpsUrl(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  try {
    return new URL(text).protocol === "https:" ? text : null;
  } catch {
    return null;
  }
}

/** The primary email address, and only when Clerk says it is verified. */
function verifiedPrimaryEmail(data: ClerkUserData): string | null {
  if (!Array.isArray(data.email_addresses)) return null;
  const primaryId = asString(data.primary_email_address_id);
  if (!primaryId) return null;

  for (const entry of data.email_addresses as unknown[]) {
    const email = entry as {
      id?: unknown;
      email_address?: unknown;
      verification?: { status?: unknown } | null;
    };
    if (email.id !== primaryId) continue;
    return email.verification?.status === "verified"
      ? asString(email.email_address)
      : null;
  }
  return null;
}

function displayNameOf(data: ClerkUserData): string | null {
  const parts = [asString(data.first_name), asString(data.last_name)].filter(
    (part): part is string => part !== null,
  );
  // Cleaned after the cut, which may leave half of an emoji (SAG-191).
  const name = cleanLine(parts.join(" ").slice(0, 100));
  // A name that would pass for the site is not shown: the username is, and the account still
  // signs up (SAG-192).
  return name && !passesForTheSite(name) ? name : null;
}

/**
 * Turns a verified Clerk event into the one change to make locally. Pure: it reads nothing and
 * writes nothing, so every rule here has a unit test. An account without a verified primary
 * email, with a reserved username, or with a malformed one is refused (`reject`) instead of
 * mirrored, so the guards never let it in.
 */
export function planClerkEvent(event: ClerkEventLike): ClerkOperation {
  if (event.type === "user.deleted") {
    const { id } = (event.data ?? {}) as { id?: unknown };
    const clerkId = asString(id);
    const at = epochToDate(event.timestamp);
    return clerkId && at ? { kind: "delete", clerkId, at } : { kind: "ignore" };
  }
  if (event.type !== "user.created" && event.type !== "user.updated") {
    return { kind: "ignore" };
  }

  const data = (event.data ?? {}) as ClerkUserData;
  const clerkId = asString(data.id);
  // The user's own update time when there is one, else the time of the event.
  const at = epochToDate(data.updated_at) ?? epochToDate(event.timestamp);
  if (!clerkId || !at) return { kind: "ignore" };

  const username = asString(data.username);
  if (!username || !/^\S{3,30}$/u.test(username)) {
    return { kind: "reject", clerkId, reason: "invalid_username" };
  }
  if (isReservedUsername(username)) {
    return { kind: "reject", clerkId, reason: "reserved_username" };
  }

  const address = verifiedPrimaryEmail(data);
  if (!address) return { kind: "reject", clerkId, reason: "no_verified_email" };
  const emailCanonical = canonicalEmail(address);
  if (!emailCanonical) {
    return { kind: "reject", clerkId, reason: "invalid_email" };
  }

  return {
    kind: "upsert",
    user: {
      clerkId,
      username,
      displayName: displayNameOf(data),
      avatarUrl: httpsUrl(data.image_url),
      hasOwnPicture:
        typeof data.has_image === "boolean" ? data.has_image : null,
      emailCanonical,
      locale: asString(data.locale)?.toLowerCase().startsWith("en")
        ? "en"
        : "es",
      at,
    },
  };
}
