// The limits of an import of reviews, which its page also shows: plain numbers, no Zod, so the
// page does not carry the schemas of `import-file.ts` (SAG-314).

/** The most bytes of a file, the same as the import of the library: the full copy fits. */
export const maxReviewImportBytes = 5 * 1024 * 1024;

/** The most reviews one import writes (ADR-063). A file with more is refused whole. */
export const maxReviewsPerImport = 200;

/** One import of reviews a day: the hours between two (ADR-063). */
export const reviewImportHours = 24;
