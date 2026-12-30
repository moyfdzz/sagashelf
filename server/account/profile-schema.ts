import { z } from "zod";

import { isReservedUsername } from "../auth/clerk-user";
import { passesForTheSite } from "./impersonation";
import { cleanLine, cleanLongText, countCharacters } from "../http/form-text";
import {
  bioMaxLength,
  displayNameMaxLength,
  usernameMaxLength,
  usernameMinLength,
} from "./profile-values";
import { canonicalTimeZone, isTimeZone } from "./time-zone";

// The schemas of the profile forms, for the actions only: the limits and the shape of a username
// are in `profile-values.ts`, without Zod, so the pages do not carry it (SAG-314).

/** A name to show as it is stored: one line, spaces collapsed, no control characters. */
export const cleanDisplayName = (value: string) =>
  cleanLine(value).normalize("NFC").replace(/\s+/g, " ").trim();

/**
 * A name to show: one line, spaces collapsed, no control characters, and nothing that would pass for
 * the site or its team (SAG-192). Empty means "none".
 */
const displayName = z
  .string()
  .transform(cleanDisplayName)
  .refine((value) => countCharacters(value) <= displayNameMaxLength, {
    message: "display_name_too_long",
  })
  .refine((value) => !passesForTheSite(value), {
    message: "display_name_reserved",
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

const localeSchema = z.enum(["es", "en"]);
const privacySchema = z.enum(["public", "friends", "private"]);

/**
 * A zone name the runtime knows (SAG-214), stored as the runtime spells it. Empty means "none",
 * which uses the fallback zone.
 */
const timeZoneSchema = z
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
  .refine((value) => !isReservedUsername(value), {
    message: "username_reserved",
  });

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

/**
 * What the profile form sends: its fields and the version of the profile it was drawn with
 * (SAG-365), which is the text `getProfile` gives and nothing else.
 */
export const profileFormSchema = profileUpdateSchema.extend({
  version: z.string().regex(/^[0-9a-f]{32}$/),
});
