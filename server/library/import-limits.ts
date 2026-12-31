// The limits of an import of the library, which its page also shows: plain numbers, no Zod, so
// the page does not carry the schemas of `import-file.ts` (SAG-314).

/** The most bytes of a file to import. A library of 5,000 titles with notes is under it. */
export const maxImportBytes = 5 * 1024 * 1024;
/**
 * The most entries one file may hold. The titles that only a provider knows are not asked for in
 * the request that carries the file: they wait in a queue (SAG-241, ADR-047).
 */
export const maxImportEntries = 5000;
/**
 * The most titles one person may have waiting in the queue, over all their imports (SAG-368,
 * ADR-047): one whole file. Each waiting title is a row that holds its entry, so without a cap one
 * account could fill the database by sending the same file again and again.
 */
export const maxWaitingTitles = 5000;
/**
 * Files one person may import in a UTC day (SAG-368, ADR-047). Each confirm parses up to 5 MB and
 * writes up to 5,000 entries in a request, whether or not anything of it waits in the queue.
 */
export const importsPerDay = 10;
