import { z } from "zod";

import { cleanLine, cleanLongText, countCharacters } from "../http/form-text";
import {
  listVisibilities,
  maxItemNote,
  maxListDescription,
  maxListTitle,
} from "./values";

// The schemas of the forms of the lists. The limits and the words the pages draw are in
// `values.ts`, without Zod, so the pages do not carry it (SAG-314).

const title = z
  .string()
  .transform(cleanLine)
  .refine(
    (text) =>
      countCharacters(text) >= 1 && countCharacters(text) <= maxListTitle,
  );

// An empty description is no description: the column holds null, not an empty text.
const description = z
  .string()
  .transform(cleanLongText)
  .refine((text) => countCharacters(text) <= maxListDescription)
  .transform((text) => (text === "" ? null : text));

const visibility = z.enum(listVisibilities);

export const createListSchema = z.strictObject({
  intent: z.literal("create"),
  title,
  description,
  visibility,
});

export const saveListSchema = z.strictObject({
  intent: z.literal("save"),
  title,
  description,
  visibility,
});

export const deleteListSchema = z.strictObject({
  intent: z.literal("delete"),
});

const mediaId = z.uuid();

// An empty note is no note: the column holds null, not an empty text.
const itemNote = z
  .string()
  .transform(cleanLongText)
  .refine((text) => countCharacters(text) <= maxItemNote)
  .transform((text) => (text === "" ? null : text));

/** The forms of the titles inside a list (SAG-113). The list is the one of the address. */
export const removeItemSchema = z.strictObject({
  intent: z.literal("remove_item"),
  mediaId,
});

export const moveItemSchema = z.strictObject({
  intent: z.literal("move_item"),
  mediaId,
  direction: z.enum(["up", "down"]),
});

export const noteItemSchema = z.strictObject({
  intent: z.literal("note_item"),
  mediaId,
  note: itemNote,
});

/** The button "Add to a list" of the title page and of the entry of the library. */
export const addToListSchema = z.strictObject({
  listId: z.uuid(),
  mediaId,
});
