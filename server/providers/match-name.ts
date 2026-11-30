/**
 * How a name from another tracker is compared with the names of a catalog (ADR-072): the same
 * rule for every provider that looks a title up by its name, so a CSV row is judged alike on TMDB,
 * Open Library and MangaDex.
 */

/** The form two names are compared in: no accents, no capitals, single spaces. */
const comparable = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();

/** Whether two names are the same once accents, capitals and spacing are set aside (ADR-072). */
export function sameName(a: string, b: string): boolean {
  const left = comparable(a);
  return left !== "" && left === comparable(b);
}

/**
 * The last word of a person's name, in the form names are compared in, or null when it has none.
 * People write an author in many ways ("J.R.R. Tolkien", "J. R. R. Tolkien", "Tolkien", "García
 * Márquez"), and the last word is what they share (SAG-297). The database reads it the same way
 * (`matchTitlesByName`): the last run of letters and digits once accents and capitals are gone.
 */
export function surnameOf(name: string): string | null {
  const words = comparable(name).match(/[\p{L}\p{N}]+/gu);
  return words?.at(-1) ?? null;
}
