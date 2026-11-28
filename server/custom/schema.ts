import { z } from "zod";

import { cleanLine, countCharacters } from "../http/form-text";

/**
 * A title a person adds because no catalog has it (SAG-19). What its form may carry, and the
 * limits agreed with the owner. The title is a row of the titles table (type `custom`); the kind of
 * story, who may see it and whether a moderator approved it are the row of `custom_entries`.
 */

/** How many custom titles a person may have. Checked in the statement that creates one (soft). */
export const maxCustomEntries = 100;
export const maxCustomTitle = 200;
/** The most episodes, pages or chapters a custom title may say it has. */
export const maxCustomParts = 2000;
export const minCustomYear = 1000;
export const maxCustomYear = 2200;

/** The kinds of story a custom title can be: every type of the catalog but `custom` itself. */
export const customKinds = [
  "anime",
  "movie",
  "series",
  "book",
  "manga",
] as const;
export type CustomKind = (typeof customKinds)[number];

export const isCustomKind = (value: string): value is CustomKind =>
  (customKinds as readonly string[]).includes(value);

/**
 * What the number of parts counts for each kind: episodes are rows of `media_parts`, so the "+1"
 * and the end of the title work as for a catalog series; pages and chapters are the total of the
 * person's library entry; a movie has none.
 */
export const partsOf = (kind: CustomKind) =>
  kind === "anime" || kind === "series"
    ? "episodes"
    : kind === "book"
      ? "pages"
      : kind === "manga"
        ? "chapters"
        : null;

// A browser sends a character as up to 12 bytes (an emoji): 2,400 for the longest title, plus the
// other fields, which are short.
export const maxCustomFormBytes = 4 * 1024;

const title = z
  .string()
  .transform(cleanLine)
  .refine(
    (text) =>
      countCharacters(text) >= 1 && countCharacters(text) <= maxCustomTitle,
  );

// An empty field means "not known". Exactly digits, so "2026 " or "1e3" is refused (SAG-23).
const wholeNumber = (min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((text) => text === "" || /^\d{1,4}$/.test(text))
    .transform((text) => (text === "" ? null : Number(text)))
    .refine((value) => value === null || (value >= min && value <= max));

export const customFieldsSchema = z.strictObject({
  title,
  kind: z.enum(customKinds),
  year: wholeNumber(minCustomYear, maxCustomYear),
  parts: wholeNumber(1, maxCustomParts),
  // A checkbox: present when ticked. Ticked means "suggest it, so others may see it once approved".
  suggest: z.literal("on").optional(),
});

export type CustomFields = {
  title: string;
  kind: CustomKind;
  year: number | null;
  /** Episodes, pages or chapters, as `partsOf` says; always null for a movie. */
  parts: number | null;
  /** Private, or suggested: others see it only once a moderator approved it. */
  visibility: "private" | "public";
};

/** The fields as the database takes them. */
export function toCustomFields(
  parsed: z.infer<typeof customFieldsSchema>,
): CustomFields {
  return {
    title: parsed.title,
    kind: parsed.kind,
    year: parsed.year,
    parts: partsOf(parsed.kind) ? parsed.parts : null,
    visibility: parsed.suggest ? "public" : "private",
  };
}

/**
 * The forms of the edit page: save the fields, put the title back in the library, or delete it
 * (asked to confirm first when it is used).
 */
export const customActionSchema = z.discriminatedUnion("intent", [
  customFieldsSchema.extend({ intent: z.literal("save") }),
  z.strictObject({ intent: z.literal("track") }),
  z.strictObject({
    intent: z.literal("delete"),
    // The answer to "it is in your library or lists: delete it anyway?".
    confirmed: z.literal("yes").optional(),
  }),
]);

/** What the page of the owner's custom titles may say just happened (`?notice=`). */
export const customNotices = ["created", "saved", "deleted"] as const;
export type CustomNotice = (typeof customNotices)[number];

export const asCustomNotice = (value: string | null): CustomNotice | null =>
  customNotices.find((notice) => notice === value) ?? null;

/** What the queue of suggested titles may say (`?notice=` and `?error=`). */
export const customDecisionNotices = ["approved", "rejected"] as const;
export const customDecisionErrors = ["changed", "invalid_request"] as const;

export const asCustomDecisionNotice = (value: string | null) =>
  customDecisionNotices.find((notice) => notice === value) ?? null;
export const asCustomDecisionError = (value: string | null) =>
  customDecisionErrors.find((error) => error === value) ?? null;

/** The form of a decision of the queue: the title, the text the moderator read, and the answer. */
export const customDecisionSchema = z.strictObject({
  mediaId: z.uuid(),
  version: z.string().min(1).max(64),
  decision: z.enum(["approve", "reject"]),
});

export const maxCustomDecisionBytes = 1024;
