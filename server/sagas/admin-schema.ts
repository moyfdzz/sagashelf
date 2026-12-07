import { z } from "zod";

import { cleanLine, countCharacters, formBytesFor } from "../http/form-text";
import { wikidataItem } from "./wikidata-item";

/** The longest name of a saga, in characters: an emoji is one. Only this form limits it. */
export const maxSagaName = 80;

/**
 * The forms of the curation screen are short; anything bigger is not from it. The longest carries
 * both names in emoji, and the rest fits in the room left (SAG-290).
 */
export const maxAdminFormBytes = formBytesFor(2 * maxSagaName, 512);

// Everyone reads the name of a saga, so it is cleaned as one line before it is counted (SAG-191).
const name = z
  .string()
  .transform(cleanLine)
  .refine(
    (text) =>
      countCharacters(text) >= 1 && countCharacters(text) <= maxSagaName,
  );

/** The two names of a saga, as its forms call them. */
const nameFields = ["titleEs", "titleEn"] as const;
type NameField = (typeof nameFields)[number];

/**
 * A create or rename refused only for its names (SAG-326): which of them failed, and both as they
 * were typed, so the page gives them back and marks the one to fix. The fields have no
 * `maxLength`, since the browser counts an emoji as two, so a name over the limit reaches here.
 * Null when anything else failed: no form of the page sends that, so it stays a plain refusal.
 */
export function nameRefusal(
  form: Record<string, FormDataEntryValue>,
  error: z.ZodError,
): {
  error: "invalid_name";
  fields: NameField[];
  values: Record<NameField, string>;
} | null {
  const failed = new Set(error.issues.map((issue) => issue.path[0]));
  const fields = nameFields.filter((field) => failed.has(field));
  const { titleEs, titleEn } = form;
  // A name missing from the form is not one typed wrong: no form of the page leaves one out.
  if (typeof titleEs !== "string" || typeof titleEn !== "string") return null;
  if (fields.length === 0 || failed.size !== fields.length) return null;
  return { error: "invalid_name", fields, values: { titleEs, titleEn } };
}

/** A Wikidata item as a person pastes it: `Q42`, `q42` or its address. Also the queue of suggestions. */
export const qid = z
  .string()
  .trim()
  .max(200)
  .transform((value) => wikidataItem(value) ?? "")
  .pipe(z.string().min(1));

export const createSagaSchema = z.strictObject({
  intent: z.literal("create"),
  titleEs: name,
  titleEn: name,
});

/**
 * What the list of sagas does: create a draft, or publish or delete a saga of a row, each after a
 * confirmation (SAG-312). The id is the one of the saga.
 */
export const sagaListActionSchema = z.discriminatedUnion("intent", [
  createSagaSchema,
  z.strictObject({ intent: z.literal("publish"), id: z.uuid() }),
  z.strictObject({ intent: z.literal("delete"), id: z.uuid() }),
]);

/** The row actions of the list that ask first, as the address names them (`?confirm=<id>&do=`). */
const sagaRowActions = ["publish", "delete"] as const;
type SagaRowAction = (typeof sagaRowActions)[number];

export const asSagaRowAction = (value: string | null): SagaRowAction | null =>
  sagaRowActions.find((action) => action === value) ?? null;

/** A saga id taken from the address (the one whose action is being confirmed), or null. */
export const asSagaId = (value: string | null): string | null => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** What the list says after a row action. Anything else in the address is ignored. */
const adminNotices = ["published", "deleted"] as const;
type AdminNotice = (typeof adminNotices)[number];

export const asAdminNotice = (value: string | null): AdminNotice | null =>
  adminNotices.find((notice) => notice === value) ?? null;

/** What the page of one saga says after a change (SAG-324). Anything else is ignored. */
const sagaPageNotices = ["renamed"] as const;
type SagaPageNotice = (typeof sagaPageNotices)[number];

export const asSagaPageNotice = (value: string | null): SagaPageNotice | null =>
  sagaPageNotices.find((notice) => notice === value) ?? null;

/** What a person can do on the page of one saga. */
export const sagaActionSchema = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("publish") }),
  z.strictObject({ intent: z.literal("unpublish") }),
  z.strictObject({
    intent: z.literal("rename"),
    titleEs: name,
    titleEn: name,
  }),
  z.strictObject({ intent: z.literal("add"), qid }),
  z.strictObject({ intent: z.literal("remove"), qid }),
  z.strictObject({
    intent: z.literal("move"),
    qid,
    direction: z.enum(["up", "down"]),
  }),
]);

/** Why a change did not happen, as the page says it. Anything else in the address is ignored. */
export const adminErrors = [
  "invalid_request",
  "slug_taken",
  "not_found",
  "already_there",
  "nothing_to_move",
] as const;
type AdminError = (typeof adminErrors)[number];

export const asAdminError = (value: string | null): AdminError | null =>
  adminErrors.find((error) => error === value) ?? null;
