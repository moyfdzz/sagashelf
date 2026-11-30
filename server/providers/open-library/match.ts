import { sameName, surnameOf } from "../match-name";
import { parseExternalId, type OpenLibrarySearchDoc } from "./map";

/**
 * How many times the editions of the next work the one chosen among several must have (SAG-297).
 * Open Library keeps the same book as many works: the real one with hundreds of editions, and
 * copies of one or a few (a study guide, a reprint filed alone, a translation). Measured 2026-11-29
 * on 40 names typed as a person would: every work picked this way was the book meant, and the
 * closest real tie ("El señor de los anillos": the trilogy against its first volume) is far below.
 */
export const editionsLead = 5;

/** A book of another tracker: its name and its author or its year (at least one of them). */
export type BookWanted = {
  title: string;
  author: string | null;
  year: number | null;
};

/**
 * The one work of a search that a tracker means by a name and an author or a year (SAG-297), or
 * null. The name must be the title of the work or of the edition that matched the search (so a
 * Spanish name finds the work Open Library files under its original title), accents and capitals
 * aside. With an author, the last word of one of its authors must be the one written, and the year
 * only breaks a tie: a person writes the year of the edition they read, and Open Library's first
 * year is often wrong. Without one, the first year of the work must be the year written. Works of
 * one title and first author are one book (`groupWorks`), and the one with the most editions
 * stands for it. Of the rest, one is taken only when it has `editionsLead` times the editions of
 * the next; otherwise it is a guess, and the row is listed instead.
 */
export function pickBook(
  docs: readonly OpenLibrarySearchDoc[],
  wanted: BookWanted,
): string | null {
  const surname = wanted.author === null ? null : surnameOf(wanted.author);
  if (wanted.author !== null && surname === null) return null;

  const named = (doc: OpenLibrarySearchDoc) =>
    sameName(wanted.title, doc.title ?? "") ||
    (doc.editions?.docs ?? []).some((edition) =>
      sameName(wanted.title, edition.title ?? ""),
    );
  const inYear = (doc: OpenLibrarySearchDoc) =>
    doc.first_publish_year === wanted.year;
  const byAuthor = (doc: OpenLibrarySearchDoc) =>
    (doc.author_name ?? []).some((name) => surnameOf(name) === surname);

  const fits = docs.filter(
    (doc) =>
      parseExternalId(doc.key ?? "") !== null &&
      named(doc) &&
      (surname === null ? inYear(doc) : byAuthor(doc)),
  );

  // One book filed as several works: the same title and first author.
  const books = new Map<string, OpenLibrarySearchDoc>();
  for (const doc of fits) {
    const key = `${(doc.title ?? "").toLocaleLowerCase()}|${(doc.author_name?.[0] ?? "").toLocaleLowerCase()}`;
    const other = books.get(key);
    if (!other || editions(doc) > editions(other)) books.set(key, doc);
  }
  let left = [...books.values()];
  if (left.length > 1 && surname !== null && left.some(inYear)) {
    left = left.filter(inYear);
  }

  const [first, second] = [...left].sort((a, b) => editions(b) - editions(a));
  if (!first) return null;
  // A work with no editions said counts as one, so two such works are a tie, not a lead.
  if (
    second &&
    editions(first) < editionsLead * Math.max(1, editions(second))
  ) {
    return null;
  }
  return parseExternalId(first.key ?? "");
}

const editions = (doc: OpenLibrarySearchDoc) => doc.edition_count ?? 0;
