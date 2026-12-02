// The limits of an import of the library, which its page also shows: plain numbers, no Zod, so
// the page does not carry the schemas of `import-file.ts` (SAG-314).

/** The most bytes of a file to import. A library of 5,000 titles with notes is under it. */
export const maxImportBytes = 5 * 1024 * 1024;
/**
 * The most entries one file may hold. The titles that only a provider knows are not asked for in
 * the request that carries the file: they wait in a queue (SAG-241, ADR-047).
 */
export const maxImportEntries = 5000;
