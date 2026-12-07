import { formBytesFor } from "../http/form-text";

// The values of the suggestions of a work for a saga (SAG-93, ADR-079), without Zod, so the pages
// can import them (SAG-314). The schemas are in `suggestion-schema.ts`.

/** The work as the person names it: a title or a Wikidata address. The column allows the same. */
export const maxSuggestedWork = 200;

/** The note that says why the work belongs. The column allows the same. */
export const maxSuggestionNote = 500;

/** How many suggestions a person may have waiting for a decision at once. */
export const maxPendingSuggestions = 20;

/** Both texts in emoji, and room for the rest of the form (SAG-299). */
export const maxSuggestionFormBytes = formBytesFor(
  maxSuggestedWork + maxSuggestionNote,
  256,
);

/** A decision of the queue: an id, the answer and a Wikidata address. */
export const maxSuggestionDecisionBytes = 1024;

/** What the page of a suggestion may say just happened (`?notice=`). */
const suggestionNotices = ["sent", "duplicate", "limit"] as const;
export type SuggestionNotice = (typeof suggestionNotices)[number];

export const asSuggestionNotice = (
  value: string | null,
): SuggestionNotice | null =>
  suggestionNotices.find((notice) => notice === value) ?? null;

/** What the queue may say (`?notice=` and `?error=`). */
const decisionNotices = ["accepted", "already_there", "rejected"] as const;
const decisionErrors = ["changed", "invalid_qid", "invalid_request"] as const;

export const asSuggestionDecisionNotice = (value: string | null) =>
  decisionNotices.find((notice) => notice === value) ?? null;
export const asSuggestionDecisionError = (value: string | null) =>
  decisionErrors.find((error) => error === value) ?? null;
