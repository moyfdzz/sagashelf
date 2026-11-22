import type { SqlExecutor } from "../db/clerk-sync";
import {
  importReviews,
  judgeReviews,
  nextReviewImportAt,
  type JudgedReview,
  type ReviewRow,
} from "../db/review-import";
import type {
  ParsedReviews,
  ReviewToImport,
  SkippedReview,
} from "./import-file";
import { reviewFingerprint } from "./rules";

/**
 * The import of reviews from a file (SAG-270, ADR-063): the preview and the import read the file
 * the same way and ask the database the same questions (`judgeReviews`, `importReviews`).
 */

/**
 * The reviews of the file with their fingerprint, ready for the database. Two reviews of the file
 * with the same text: the first goes on and the next is listed, as a written one would be refused.
 * The level is the file's only when the person asked to keep it; otherwise an import never makes
 * anything public, like the import of the library.
 */
async function rowsOf(
  reviews: readonly ReviewToImport[],
  keepVisibility: boolean,
): Promise<{ rows: ReviewRow[]; skipped: SkippedReview[] }> {
  const rows: ReviewRow[] = [];
  const skipped: SkippedReview[] = [];
  const texts = new Set<string>();
  for (const review of reviews) {
    const fingerprint = await reviewFingerprint(review.body);
    if (texts.has(fingerprint)) {
      skipped.push({ title: review.title, reason: "duplicate_text" });
      continue;
    }
    texts.add(fingerprint);
    rows.push({
      key: review.key,
      provider: review.source.provider,
      id: review.source.id,
      body: review.body,
      fingerprint,
      spoiler: review.spoiler,
      visibility: keepVisibility ? review.visibility : "private",
      createdAt: review.createdAt,
      updatedAt: review.updatedAt,
    });
  }
  return { rows, skipped };
}

/** The reviews the database refused, by title, in the order of the file. */
function refused(
  judged: readonly JudgedReview[],
  reviews: readonly ReviewToImport[],
): SkippedReview[] {
  const titles = new Map(reviews.map((review) => [review.key, review.title]));
  return judged.flatMap(({ key, verdict }): SkippedReview[] =>
    verdict === "ok" ? [] : [{ title: titles.get(key) ?? "", reason: verdict }],
  );
}

export type ReviewImportPreview = {
  add: number;
  skipped: SkippedReview[];
  /** Of the reviews that would go in, how many the file has as public or for friends. */
  shared: { public: number; friends: number };
  /** When the person may import again, or null when they may now (ISO). */
  nextAt: string | null;
};

export async function previewReviewImport(
  db: SqlExecutor,
  userId: string,
  parsed: ParsedReviews,
): Promise<ReviewImportPreview> {
  const { rows, skipped } = await rowsOf(parsed.reviews, true);
  const [judged, next] = await Promise.all([
    judgeReviews(db, userId, rows),
    nextReviewImportAt(db, userId),
  ]);
  const going = new Set(
    judged.filter((one) => one.verdict === "ok").map((one) => one.key),
  );
  const levels = rows.filter((row) => going.has(row.key));
  return {
    add: going.size,
    skipped: [
      ...parsed.skipped,
      ...skipped,
      ...refused(judged, parsed.reviews),
    ],
    shared: {
      public: levels.filter((row) => row.visibility === "public").length,
      friends: levels.filter((row) => row.visibility === "friends").length,
    },
    nextAt: next?.toISOString() ?? null,
  };
}

export type ReviewImportResult =
  | { status: "imported"; imported: number; skipped: SkippedReview[] }
  | { status: "too_soon"; nextAt: string | null };

export async function runReviewImport(
  db: SqlExecutor,
  userId: string,
  parsed: ParsedReviews,
  keepVisibility: boolean,
): Promise<ReviewImportResult> {
  const { rows, skipped } = await rowsOf(parsed.reviews, keepVisibility);
  const result = await importReviews(
    db,
    userId,
    rows,
    rows.map(() => crypto.randomUUID()),
  );
  if (result.status === "too_soon") {
    const next = await nextReviewImportAt(db, userId);
    return { status: "too_soon", nextAt: next?.toISOString() ?? null };
  }
  return {
    status: "imported",
    imported: result.imported,
    skipped: [
      ...parsed.skipped,
      ...skipped,
      ...refused(result.judged, parsed.reviews),
    ],
  };
}
