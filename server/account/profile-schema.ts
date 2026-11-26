import { z } from "zod";

import { reservedUsernames } from "../auth/clerk-user";
import { cleanLine, cleanLongText, countCharacters } from "../http/form-text";
import { canonicalTimeZone, isTimeZone } from "./time-zone";

// The limits match the `users` table (bio <= 500 characters, username 3 to 30, two languages).
export const displayNameMaxLength = 50;
export const bioMaxLength = 500;
export const usernameMinLength = 3;
export const usernameMaxLength = 30;

/** A name to show: one line, spaces collapsed, no control characters. Empty means "none". */
const displayName = z
  .string()
  .transform((value) =>
    cleanLine(value).normalize("NFC").replace(/\s+/g, " ").trim(),
  )
  .refine((value) => countCharacters(value) <= displayNameMaxLength, {
    message: "display_name_too_long",
  })
  .transform((value) => (value === "" ? null : value));

/**
 * A short text about the person. It is stored as plain text and the pages escape it when they
 * draw it, so tags are not removed here, only control characters. Line breaks are kept, and
 * three or more in a row become two. Empty means "none".
 */
const bio = z
  .string()
  .transform((value) =>
    cleanLongText(value)
      .normalize("NFC")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  )
  .refine((value) => countCharacters(value) <= bioMaxLength, {
    message: "bio_too_long",
  })
  .transform((value) => (value === "" ? null : value));

export const localeSchema = z.enum(["es", "en"]);
export const privacySchema = z.enum(["public", "friends", "private"]);

/**
 * A zone name the runtime knows (SAG-214), stored as the runtime spells it. Empty means "none",
 * which uses the fallback zone.
 */
export const timeZoneSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || isTimeZone(value), {
    message: "invalid_time_zone",
  })
  .transform((value) => (value === "" ? null : canonicalTimeZone(value)));

/**
 * The username a person asks for. Clerk is the source of truth and enforces its own rules; this
 * check runs first so that a reserved or malformed name is refused before any request to Clerk.
 */
export const usernameSchema = z
  .string()
  .trim()
  .min(usernameMinLength, { message: "username_too_short" })
  .max(usernameMaxLength, { message: "username_too_long" })
  .regex(/^\S+$/u, { message: "username_has_spaces" })
  .refine((value) => !reservedUsernames.has(value.toLowerCase()), {
    message: "username_reserved",
  });

/**
 * Whether a path segment has the shape of a username: a length the rules allow and no space or
 * character that would break a path. The database decides if the name exists; this only keeps a
 * path that cannot be one from reaching it (SAG-119, one copy for every page of a profile).
 */
export const usernameShape = /^[^\s/?#%\\]{3,30}$/;

/**
 * What the profile form may change. `strict` makes any other key an error, so a request that
 * carries `role`, `clerkId`, `deletedAt` or an email is refused instead of ignored. Every field
 * is optional, so a form can send only what it edits.
 */
export const profileUpdateSchema = z
  .object({
    displayName: displayName.optional(),
    bio: bio.optional(),
    locale: localeSchema.optional(),
    privacy: privacySchema.optional(),
    timeZone: timeZoneSchema.optional(),
  })
  .strict();

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
