import {
  stopStatuses,
  type GoogleBook,
  type GoogleBooksClient,
} from "../providers/google-books";
import { ProviderError } from "../providers/http";
import type { MediaProvider } from "../providers/types";

/** The longest the search waits for Google Books, and then for Open Library to read its ISBNs. */
export const fallbackDeadlineMs = 1500;

/**
 * A book only Google Books found, and what opens when it is chosen: the same book on Open Library,
 * found by its ISBN, or no page here, and why (SAG-67, ADR-073).
 */
export type FallbackBook = GoogleBook & {
  opens:
    | { openLibraryId: string }
    | { none: "no_isbn" | "not_in_open_library" | "open_library_down" };
};

export type FallbackAnswer = {
  books: FallbackBook[];
  /** Google Books was asked and did not answer. */
  failed: boolean;
};

/**
 * Asks Google Books, then Open Library for the works of the ISBNs it gave, in one request. Each
 * step has its own short deadline and a failure only costs what it would have added: the search
 * never waits more than twice `deadlineMs` for this. Nothing of the answer is cached or saved.
 */
export async function askBookFallback(
  deps: {
    fallback: GoogleBooksClient;
    /** Open Library, or null when this deployment has it off. */
    openLibrary: MediaProvider | null;
    /** Open Library failed this search, so it is not asked again. */
    openLibraryFailed: boolean;
    deadlineMs?: number;
    log: (line: string) => void;
    now?: () => number;
  },
  input: { query: string; includeAdult: boolean },
): Promise<FallbackAnswer> {
  const { fallback, log } = deps;
  const deadlineMs = deps.deadlineMs ?? fallbackDeadlineMs;
  const now = deps.now ?? Date.now;
  // The same line as every other provider of the search, never with the text that was searched.
  const logCall = (ms: number, ok: boolean) =>
    log(
      JSON.stringify({
        event: "search.provider",
        provider: "google_books",
        ms,
        ok,
        queryLength: input.query.length,
        type: "book",
      }),
    );

  const started = now();
  let found: GoogleBook[];
  try {
    found = await fallback.search(input.query, {
      signal: AbortSignal.timeout(deadlineMs),
      includeAdult: input.includeAdult,
    });
  } catch (error) {
    logCall(now() - started, false);
    // The quota ran out, or the key was refused: said on its own line, so it is easy to find.
    if (
      error instanceof ProviderError &&
      stopStatuses.some((status) => status === error.status)
    ) {
      log(
        JSON.stringify({
          event: "search.google_books_quota",
          status: error.status,
        }),
      );
    }
    return { books: [], failed: true };
  }
  logCall(now() - started, true);

  const isbns = [...new Set(found.flatMap((book) => book.isbns))];
  const openLibrary = deps.openLibraryFailed ? null : deps.openLibrary;
  // Null when Open Library could not answer: it failed this search, or it fails now.
  let works: Map<string, string> | null = new Map();
  if (deps.openLibraryFailed) works = null;
  else if (openLibrary?.worksByIsbn && isbns.length > 0) {
    try {
      works = await openLibrary.worksByIsbn(isbns, {
        signal: AbortSignal.timeout(deadlineMs),
      });
    } catch {
      // The books are still shown; they only cannot open a page here this time.
      works = null;
    }
  }

  return {
    books: found.map((book) => ({ ...book, opens: opensOf(book, works) })),
    failed: false,
  };
}

function opensOf(
  book: GoogleBook,
  works: Map<string, string> | null,
): FallbackBook["opens"] {
  if (book.isbns.length === 0) return { none: "no_isbn" };
  if (!works) return { none: "open_library_down" };
  // The ISBNs of one volume can name two works on Open Library; then none is chosen.
  const ids = new Set(book.isbns.flatMap((isbn) => works.get(isbn) ?? []));
  const [only] = ids;
  return ids.size === 1 && only !== undefined
    ? { openLibraryId: only }
    : { none: "not_in_open_library" };
}
