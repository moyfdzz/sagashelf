/**
 * The length of a review, for the counter of the form. A copy of `server/reviews/rules.ts` and of
 * the cleaning of `server/http/form-text.ts`, which `app/lib` cannot import;
 * `app/routes/review-limits.test.ts` keeps both equal.
 */
export const reviewMinLength = 500;
export const reviewMaxLength = 5000;

// The same two patterns the server cleans a long text with.
const notText =
  /(?![\t\n])[\p{Cc}\p{Cs}\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;
const somethingToSee = /[^\s\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u;

/**
 * The length the way the server counts it: of the cleaned text, one per code point, so an emoji
 * counts once.
 */
export const reviewLength = (body: string) => {
  const text = body.replace(/\r\n?/g, "\n").replace(notText, "");
  return somethingToSee.test(text) ? [...text.trim()].length : 0;
};
