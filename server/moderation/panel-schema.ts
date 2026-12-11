import { z } from "zod";

import { usernameShape } from "../account/profile-values";
import {
  cleanLongText,
  countCharacters,
  formBytesFor,
} from "../http/form-text";

/** The longest internal note. Only the audit log keeps it, and the person never sees it. */
export const maxNoteLength = 200;

/**
 * The forms of the panel carry an action, an id or a username, a reason and a short note: the
 * longest note in emoji, and room for the rest (SAG-290).
 */
export const maxModerationFormBytes = formBytesFor(maxNoteLength, 1024);

/** A username as the form or the address gives it, or null if it cannot be one. */
export const asPersonName = (value: string | null): string | null => {
  const name = value?.trim() ?? "";
  return usernameShape.test(name) ? name : null;
};

const personName = z.string().trim().regex(usernameShape);

/**
 * An internal note: only the audit log keeps it, and an empty one is none. Cleaned like the other
 * notes before it is counted (SAG-191).
 */
const note = z
  .string()
  .transform(cleanLongText)
  .refine((text) => countCharacters(text) <= maxNoteLength)
  .optional()
  .transform((value) => value || null);

const answer = <Intent extends string>(intent: Intent) =>
  z.strictObject({ intent: z.literal(intent), id: z.uuid() });

/**
 * What an administrator can do from the panel. The id is the one of a report, except for `lift`,
 * which names the account. The reason of a warning is checked against the kind of the report by the
 * route, which has read it. The `_person` actions (SAG-146) are about a person named by username,
 * with no report: the server finds the person, and the form never carries their id.
 */
export const moderationActionSchema = z.discriminatedUnion("intent", [
  answer("dismiss"),
  answer("restore"),
  answer("remove"),
  // A report of minors whose picture cannot be removed any more (SAG-330).
  answer("confirm_case"),
  answer("suspend"),
  answer("ban"),
  // A report of a review (ADR-057): remove it, ask its author to mark it as a spoiler, or close
  // the reports once the author did.
  answer("remove_review"),
  answer("ask_spoiler"),
  answer("close_fixed"),
  // `username` only says which card of the panel to show again afterwards.
  z.strictObject({
    intent: z.literal("lift"),
    id: z.uuid(),
    username: personName.optional(),
  }),
  z.strictObject({
    intent: z.literal("warn"),
    id: z.uuid(),
    reason: z.string().max(40),
  }),
  z.strictObject({
    intent: z.literal("warn_person"),
    username: personName,
    reason: z.string().max(40),
    note,
  }),
  z.strictObject({
    intent: z.literal("suspend_person"),
    username: personName,
    note,
  }),
  z.strictObject({
    intent: z.literal("ban_person"),
    username: personName,
    note,
  }),
]);

/** The actions on a person with no report, which carry an internal note. */
const noteIntents = ["warn_person", "suspend_person", "ban_person"] as const;
type NoteIntent = (typeof noteIntents)[number];

/**
 * An action on a person refused only for its note (SAG-326): the note as it was typed and the
 * action that sent it, and the reason of a warning, so the page gives them back in that form. The field has no `maxLength`, since
 * the browser counts an emoji as two, so a note over the limit reaches here. Null when anything
 * else failed: no form of the panel sends that, so it stays a plain refusal.
 */
export function noteRefusal(
  form: Record<string, FormDataEntryValue>,
  error: z.ZodError,
): {
  error: "note_too_long";
  intent: NoteIntent;
  note: string;
  reason: string | null;
} | null {
  const intent = noteIntents.find((value) => value === form.intent);
  const onlyNote = error.issues.every((issue) => issue.path[0] === "note");
  if (!intent || !onlyNote || typeof form.note !== "string") return null;
  // Only the note failed, so a reason sent is one the schema knows.
  const reason = typeof form.reason === "string" ? form.reason : null;
  return { error: "note_too_long", intent, note: form.note, reason };
}

/** The actions that ask to be confirmed in a modal first, because they cannot be taken back here. */
const confirmedActions = [
  "remove",
  "confirm_case",
  "remove_review",
  "suspend",
  "ban",
] as const;
type ConfirmedAction = (typeof confirmedActions)[number];

export const asConfirmedAction = (
  value: string | null,
): ConfirmedAction | null =>
  confirmedActions.find((action) => action === value) ?? null;

/** The actions on a person with no report that ask to be confirmed: a picture is not theirs here. */
export const asPersonConfirm = (
  value: string | null,
): "suspend" | "ban" | null => {
  const action = asConfirmedAction(value);
  return action === "suspend" || action === "ban" ? action : null;
};

/** What the page says after an action. Anything else in the address is ignored. */
const moderationNotices = [
  "dismissed",
  "restored",
  "removed",
  "case_confirmed",
  "warned",
  "suspended",
  "banned",
  "banned_no_clerk",
  "lifted",
  "lifted_no_clerk",
  "review_removed",
  "spoiler_asked",
  "review_closed",
] as const;
type ModerationNotice = (typeof moderationNotices)[number];

/**
 * Why an action did not happen: the report was answered already or is not what the action needs
 * (`not_found`), the person changed their picture since (`outdated`), the account is an
 * administrator or is the administrator's own (`not_allowed`), the picture is hidden and must be
 * restored or removed before a warning (`picture_hidden`), Clerk refused (`failed`), or Clerk banned
 * the account and the write here found nothing to change (`clerk_changed`, SAG-169).
 */
const moderationErrors = [
  "invalid_request",
  "not_found",
  "outdated",
  "not_allowed",
  "picture_hidden",
  "failed",
  "clerk_changed",
] as const;
type ModerationError = (typeof moderationErrors)[number];

export const asModerationNotice = (
  value: string | null,
): ModerationNotice | null =>
  moderationNotices.find((notice) => notice === value) ?? null;

export const asModerationError = (
  value: string | null,
): ModerationError | null =>
  moderationErrors.find((error) => error === value) ?? null;

/**
 * The detail of a refusal of Clerk, as the address gives it (SAG-151). It is only drawn as text,
 * but it comes from the address: only a short string of safe characters is taken.
 */
export const asModerationDetail = (value: string | null): string | null =>
  value !== null && /^[A-Za-z0-9_. -]{1,60}$/.test(value) ? value : null;

/** A report id taken from the address (the picture to show, the action to confirm), or null. */
export const asReportId = (value: string | null): string | null => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};
