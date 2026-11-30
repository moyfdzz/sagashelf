import { titleYear } from "../../db/storable-dates";
import { providerLineOrNull } from "../../http/form-text";
import { isServedFile } from "../../images/sources";
import { normalizeIsbn } from "../isbn";

/** What the search of Google Books sends for one volume, reduced to the fields that are read. */
export type GoogleBooksVolume = {
  id?: string;
  volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    /** `1965`, `1990-09` or `2005-08-02`. */
    publishedDate?: string;
    industryIdentifiers?: { type?: string; identifier?: string }[];
    imageLinks?: { thumbnail?: string; smallThumbnail?: string };
    /** `MATURE` or `NOT_MATURE` (the discovery document of the API, read 2026-11-30). */
    maturityRating?: string;
  };
};

/**
 * One book of Google Books as the search shows it (SAG-67, ADR-073). It is never a
 * `NormalizedMedia`: nothing of it can reach `saveMedia`, because Google's terms forbid keeping
 * its content, and it lives only in the answer of one search.
 */
export type GoogleBook = {
  /** The id of the volume at Google, which builds the address of its page and of its cover. */
  volumeId: string;
  title: string;
  authors: string[];
  year: number | null;
  /** Its ISBNs in the 13-digit form, which can find the same book on Open Library. */
  isbns: string[];
  /** The file the image proxy serves for its cover, or null when Google has none. */
  coverFile: string | null;
};

// The ids Google gives a volume: twelve letters, digits, `_` or `-` (`B1hSG45JCX4C`).
const volumeIdPattern = /^[A-Za-z0-9_-]{12}$/;

/** The address of the page of a volume at Google Books, which every result must link to. */
export function googleBooksPage(volumeId: string): string {
  return `https://books.google.com/books?${new URLSearchParams({ id: volumeId })}`;
}

/**
 * The book of one volume, or null when it has no id or no title. The id is checked before it is
 * used in an address, and the cover is only the id, so nothing Google sends is followed as a link.
 */
export function mapVolume(volume: GoogleBooksVolume): GoogleBook | null {
  const volumeId = volume.id;
  if (!volumeId || !volumeIdPattern.test(volumeId)) return null;
  const info = volume.volumeInfo ?? {};
  const title = providerLineOrNull(info.title);
  if (!title) return null;

  const isbns = new Set<string>();
  for (const identifier of info.industryIdentifiers ?? []) {
    if (identifier.type !== "ISBN_13" && identifier.type !== "ISBN_10") {
      continue;
    }
    const isbn = normalizeIsbn(identifier.identifier ?? "");
    if (isbn) isbns.add(isbn);
  }

  const coverFile = `${volumeId}.jpg`;
  return {
    volumeId,
    title,
    authors: (info.authors ?? []).flatMap((name) => {
      const clean = providerLineOrNull(name);
      return clean ? [clean] : [];
    }),
    year: titleYear(Number(/^[0-9]{4}/.exec(info.publishedDate ?? "")?.[0])),
    isbns: [...isbns],
    coverFile:
      info.imageLinks?.thumbnail && isServedFile("google_books", coverFile)
        ? coverFile
        : null,
  };
}
