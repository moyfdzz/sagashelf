import type { ProfileDb } from "../db/profile";
import { reviewsForExport, type ExportedReview } from "../db/reviews";

/**
 * The file of "Download only my reviews" (SAG-270, ADR-063): the same reviews as the full copy, in
 * the same shape, so the import reads either file. A review a moderator removed is left out: this
 * file is for moving reviews, and a removed one cannot be imported (the full copy keeps it).
 */
export type ReviewsFile = {
  schemaVersion: 1;
  kind: "reviews";
  exportedAt: string;
  reviews: ExportedReview[];
};

export async function exportReviews(
  db: ProfileDb,
  userId: string,
  now: Date = new Date(),
): Promise<ReviewsFile> {
  const reviews = await reviewsForExport(db, userId);
  return {
    schemaVersion: 1,
    kind: "reviews",
    exportedAt: now.toISOString(),
    reviews: reviews.filter((review) => !review.removed),
  };
}
