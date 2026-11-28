import { z } from "zod";

import type { SqlExecutor } from "../db/clerk-sync";
import {
  createCustomEntry,
  deleteCustomEntry,
  getOwnCustomEntry,
  trackCustomEntry,
  updateCustomEntry,
} from "../db/custom-entries";
import {
  customActionSchema,
  customFieldsSchema,
  toCustomFields,
  type CustomNotice,
} from "./schema";

/** What the form had, as text, so a form that was refused comes back with what the person wrote. */
export type CustomFormValues = {
  title: string;
  kind: string;
  year: string;
  parts: string;
  suggest: boolean;
};

export type CustomError = "invalid_request" | "limit" | "not_found";

export type CustomActionOutcome =
  | { ok: true; to: string }
  | { ok: false; status: number; error: CustomError; values: CustomFormValues };

type Form = Record<string, FormDataEntryValue>;

const text = (value: FormDataEntryValue | undefined) =>
  typeof value === "string" ? value : "";

const valuesOf = (form: Form): CustomFormValues => ({
  title: text(form.title),
  kind: text(form.kind),
  year: text(form.year),
  parts: text(form.parts),
  suggest: form.suggest === "on",
});

const refused = (
  form: Form,
  error: CustomError,
  status: number,
): CustomActionOutcome => ({
  ok: false,
  status,
  error,
  values: valuesOf(form),
});

/** A title id taken from the address. Anything that is not an id is a title that is not there. */
export const asMediaId = (value: string | null | undefined): string | null => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** The page of the owner's custom titles, saying what just happened. */
export const customListPath = (notice: CustomNotice) =>
  `/library/custom?notice=${notice}`;

/** Creates a custom title of the person of the session, in their library as "planned". */
export async function runCreateCustom(
  db: SqlExecutor,
  ownerId: string,
  form: Form,
): Promise<CustomActionOutcome> {
  const parsed = customFieldsSchema.safeParse(form);
  if (!parsed.success) return refused(form, "invalid_request", 400);

  const result = await createCustomEntry(
    db,
    ownerId,
    toCustomFields(parsed.data),
  );
  return result.outcome === "created"
    ? { ok: true, to: customListPath("created") }
    : refused(form, "limit", 409);
}

/**
 * Saves, puts back in the library or deletes one custom title of the person of the session. Deleting a title that is still in
 * their library or in one of their lists asks first: the form comes back to the page with the
 * question, and only the answer to it (`confirmed`) deletes.
 */
export async function runCustomAction(
  db: SqlExecutor,
  ownerId: string,
  mediaId: string,
  form: Form,
): Promise<CustomActionOutcome> {
  const parsed = customActionSchema.safeParse(form);
  if (!parsed.success) return refused(form, "invalid_request", 400);

  if (parsed.data.intent === "track") {
    return (await trackCustomEntry(db, ownerId, mediaId))
      ? { ok: true, to: `/library/${mediaId}` }
      : refused(form, "not_found", 404);
  }

  if (parsed.data.intent === "delete") {
    if (!parsed.data.confirmed) {
      const entry = await getOwnCustomEntry(db, ownerId, mediaId);
      if (!entry) return refused(form, "not_found", 404);
      if (entry.inLibrary || entry.lists > 0) {
        return { ok: true, to: `/library/custom/${mediaId}?confirm=delete` };
      }
    }
    return (await deleteCustomEntry(db, ownerId, mediaId))
      ? { ok: true, to: customListPath("deleted") }
      : refused(form, "not_found", 404);
  }

  const result = await updateCustomEntry(
    db,
    ownerId,
    mediaId,
    toCustomFields(parsed.data),
  );
  return result === "saved"
    ? { ok: true, to: customListPath("saved") }
    : refused(form, "not_found", 404);
}
