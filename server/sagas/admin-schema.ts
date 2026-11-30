import { z } from "zod";

import {
  cleanLine,
  countCharacters,
  encodedBytesPerCharacter,
} from "../http/form-text";

/** The longest name of a saga, in characters: an emoji is one. Only this form limits it. */
export const maxSagaName = 80;

/**
 * The forms of the curation screen are short; anything bigger is not from it. The longest carries
 * both names in emoji, and the rest fits in the room left (SAG-290).
 */
export const maxAdminFormBytes =
  2 * maxSagaName * encodedBytesPerCharacter + 512;

// Everyone reads the name of a saga, so it is cleaned as one line before it is counted (SAG-191).
const name = z
  .string()
  .transform(cleanLine)
  .refine(
    (text) =>
      countCharacters(text) >= 1 && countCharacters(text) <= maxSagaName,
  );

/** A Wikidata item as a person pastes it: `Q42`, `q42` or its address. */
const qid = z
  .string()
  .trim()
  .max(200)
  .transform((value) => (value.split("/").pop() ?? "").toUpperCase())
  .pipe(z.string().regex(/^Q[0-9]{1,12}$/));

export const createSagaSchema = z.strictObject({
  intent: z.literal("create"),
  titleEs: name,
  titleEn: name,
});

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
export type AdminError = (typeof adminErrors)[number];

export const asAdminError = (value: string | null): AdminError | null =>
  adminErrors.find((error) => error === value) ?? null;
