import { z } from "zod";

import {
  cleanLine,
  cleanLongText,
  countCharacters,
  withNewLines,
} from "../http/form-text";
import { qid } from "./admin-schema";
import { maxSuggestedWork, maxSuggestionNote } from "./suggestion-values";

// The schemas of the suggestions of a work (SAG-93), for the actions only: the limits and the
// notices are in `suggestion-values.ts`, without Zod, so the pages do not carry it (SAG-314).

// Everyone who moderates reads the work, so it is cleaned as one line before it is counted.
const work = z
  .string()
  .transform(cleanLine)
  .refine((text) => countCharacters(text) >= 1, { message: "work_required" })
  .refine((text) => countCharacters(text) <= maxSuggestedWork, {
    message: "work_too_long",
  });

const note = z
  .string()
  .transform(cleanLongText)
  .refine((text) => countCharacters(text) <= maxSuggestionNote, {
    message: "note_too_long",
  })
  .optional();

/** The form of a suggestion: the work and an optional note. The author is the session's. */
export const suggestionFormSchema = z.strictObject({ work, note });

/** Why a suggestion was refused, for the message of the page and the field it marks. */
export type SuggestionFormError =
  "work_required" | "work_too_long" | "note_too_long" | "invalid_request";

/**
 * The answer to a suggestion the schema refused: why, and what was typed, so a mistake does not
 * cost the text (SAG-320). The texts come back whole, even over the limit: the fields have no
 * `maxLength` (an emoji is two units for the browser), and the note's counter shows the excess.
 */
export function suggestionRefusal(
  error: z.ZodError,
  fields: Record<string, FormDataEntryValue>,
): {
  error: SuggestionFormError;
  values: { work: string; note: string };
} {
  const text = (value: FormDataEntryValue | undefined) =>
    typeof value === "string" ? value : "";
  // The first rule a field broke, in the order of the form.
  const known = new Set<SuggestionFormError>([
    "work_required",
    "work_too_long",
    "note_too_long",
  ]);
  const first = error.issues.find((issue) =>
    known.has(issue.message as SuggestionFormError),
  );
  const unknownField = error.issues.some(
    (issue) => issue.path[0] !== "work" && issue.path[0] !== "note",
  );
  return {
    error:
      first && !unknownField
        ? (first.message as SuggestionFormError)
        : "invalid_request",
    values: {
      work: text(fields.work),
      note: withNewLines(text(fields.note)),
    },
  };
}

/**
 * A decision of the queue. Accepting needs the Wikidata item to add, as the administrator
 * confirmed or found it. Rejecting ignores the field: one form of the queue has both buttons.
 */
export const suggestionDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({ id: z.uuid(), decision: z.literal("accept"), qid }),
  z.strictObject({
    id: z.uuid(),
    decision: z.literal("reject"),
    qid: z.string().max(200).optional(),
  }),
]);
