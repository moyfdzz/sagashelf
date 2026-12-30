import type { LibraryEntryData } from "~/routes/library.$mediaId";

type Entry = LibraryEntryData["entry"];

/** The fields the form of the entry edits. The favorite, the pin and the alerts have their own forms. */
const editedFields = [
  "status",
  "progress",
  "progressUnit",
  "progressTotal",
  "score",
  "startedAt",
  "finishedAt",
  "notes",
  "visibility",
] as const satisfies readonly (keyof Entry)[];

/**
 * The key of the form of the entry (SAG-366): what is saved of the fields it edits, and nothing
 * else. The form is drawn again only when one of them changes, so pressing Favorite, Pin or the
 * alerts, which load the entry again, never throws away what is being typed.
 */
export const entryFormKey = (
  saved: Pick<Entry, (typeof editedFields)[number]>,
) => JSON.stringify(editedFields.map((field) => saved[field]));
