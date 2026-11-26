import { z } from "zod";

import { storableInstant } from "../db/storable-dates";
import { cleanLine } from "../http/form-text";
import { bodyProblem, normalizeReviewBody, type BodyProblem } from "./rules";

/**
 * The file of an import of reviews (SAG-270, ADR-063): the reviews-only file of "My data", or the
 * full copy, of which only `reviews` is read. Only the SagaShelf format is accepted; another
 * service gets its own ticket after its terms are read.
 */

/** The most bytes of a file, the same as the import of the library: the full copy fits. */
export const maxReviewImportBytes = 5 * 1024 * 1024;

/** The most reviews one import writes (ADR-063). A file with more is refused whole. */
export const maxReviewsPerImport = 200;

/** One import of reviews a day: the hours between two (ADR-063). */
export const reviewImportHours = 24;

/** Why a review of the file is left out. Each code has its text under settings.importReviews.reasons. */
export type ReviewSkipReason =
  | "invalid"
  | "no_source"
  | "duplicate"
  | "removed"
  | BodyProblem
  // The ones below are decided by the database.
  | "not_found"
  | "not_started"
  | "exists"
  | "duplicate_text";

export type SkippedReview = { title: string; reason: ReviewSkipReason };

/** One review of the file that passed every rule that needs no database. */
export type ReviewToImport = {
  /** `provider:id`, unique in the file. */
  key: string;
  title: string;
  source: { provider: string; id: string };
  body: string;
  spoiler: boolean;
  visibility: "public" | "friends" | "private";
  /** When it was written, kept from the file (ISO). Never in the future. */
  createdAt: string;
  /** When it was last edited (ISO), never before `createdAt` nor in the future. */
  updatedAt: string;
};

export type ParsedReviews = {
  reviews: ReviewToImport[];
  skipped: SkippedReview[];
};

export type ReviewParseError =
  "invalid_file" | "unsupported_version" | "too_many";

const fileSchema = z.object({
  schemaVersion: z.number(),
  reviews: z.array(z.unknown()),
});

/** One review of the file. Only these fields are read: anything else is left alone. */
const reviewSchema = z.object({
  title: z
    .string()
    .max(300)
    .nullable()
    .catch(null)
    .transform((value) => cleanLine(value ?? "")),
  // The same pattern as the library import: the catalog id of the title in its source.
  source: z.object({
    provider: z.string().regex(/^[a-z_]{1,20}$/),
    id: z.string().regex(/^[A-Za-z0-9_./:-]{1,64}$/),
  }),
  // Longer than any review on purpose: the length is checked by the rules of a review, so a long
  // one is listed as too long instead of invalid.
  body: z.string().max(25_000),
  spoiler: z.boolean().catch(false),
  // Missing or unknown reads as private, like the library import.
  visibility: z.enum(["public", "friends", "private"]).catch("private"),
  removed: z.boolean().catch(false),
  createdAt: storableInstant,
  updatedAt: storableInstant.nullable().catch(null),
});

const titleOf = (raw: unknown): string => {
  const title = (raw as { title?: unknown } | null)?.title;
  // Cleaned after the cut, which may leave half of an emoji.
  return typeof title === "string" ? cleanLine(title.slice(0, 300)) : "";
};

const hasSource = (raw: unknown): boolean => {
  const source = (raw as { source?: unknown } | null)?.source;
  return typeof source === "object" && source !== null;
};

const isRemoved = (raw: unknown): boolean =>
  (raw as { removed?: unknown } | null)?.removed === true;

/**
 * Reads the text of a file. The file is data from outside, so only `reviews` is read and only the
 * fields of `reviewSchema`. A review that a moderator removed is left out, so an import never brings
 * back a text that was taken down (ADR-057). Every other rule of a written review that needs no
 * database is checked here; a review that does not pass is listed and the rest still go. Two
 * reviews of the same title count once. `now` is when the import runs: a date after it is invalid.
 */
export function parseReviewFile(
  text: string,
  now: Date = new Date(),
): { ok: true; value: ParsedReviews } | { ok: false; error: ReviewParseError } {
  if (new TextEncoder().encode(text).byteLength > maxReviewImportBytes) {
    return { ok: false, error: "invalid_file" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid_file" };
  }
  const file = fileSchema.safeParse(json);
  if (!file.success) return { ok: false, error: "invalid_file" };
  if (file.data.schemaVersion !== 1) {
    return { ok: false, error: "unsupported_version" };
  }
  // The removed ones never count: the full copy keeps them as a record.
  const rawReviews = file.data.reviews;
  if (
    rawReviews.filter((raw) => !isRemoved(raw)).length > maxReviewsPerImport
  ) {
    return { ok: false, error: "too_many" };
  }

  const reviews: ReviewToImport[] = [];
  const skipped: SkippedReview[] = [];
  const seen = new Set<string>();
  const latest = now.getTime();
  for (const raw of rawReviews) {
    const title = titleOf(raw);
    if (isRemoved(raw)) {
      skipped.push({ title, reason: "removed" });
      continue;
    }
    if (!hasSource(raw)) {
      skipped.push({ title, reason: "no_source" });
      continue;
    }
    const parsed = reviewSchema.safeParse(raw);
    const created = parsed.success ? Date.parse(parsed.data.createdAt) : NaN;
    if (!parsed.success || !(created <= latest)) {
      skipped.push({ title, reason: "invalid" });
      continue;
    }
    const review = parsed.data;
    const key = `${review.source.provider}:${review.source.id}`;
    if (seen.has(key)) {
      skipped.push({ title, reason: "duplicate" });
      continue;
    }
    const body = normalizeReviewBody(review.body);
    const problem = bodyProblem(body);
    if (problem) {
      skipped.push({ title, reason: problem });
      continue;
    }
    seen.add(key);
    // An edit date before the review or in the future is not trusted: it reads as the review's own.
    const edited =
      review.updatedAt === null ? NaN : Date.parse(review.updatedAt);
    const updated = edited >= created && edited <= latest ? edited : created;
    reviews.push({
      key,
      title,
      source: review.source,
      body,
      spoiler: review.spoiler,
      visibility: review.visibility,
      createdAt: new Date(created).toISOString(),
      updatedAt: new Date(updated).toISOString(),
    });
  }
  return { ok: true, value: { reviews, skipped } };
}
