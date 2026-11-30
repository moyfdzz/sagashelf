import { createHttpClient, type HttpClient } from "../http";
import { mapVolume, type GoogleBook, type GoogleBooksVolume } from "./map";

export type { GoogleBook } from "./map";
export { googleBooksPage } from "./map";

const baseUrl = "https://www.googleapis.com/books/v1/volumes";

// The page of results Google shows; its terms do not let us reorder or cut it (ADR-073).
const pageSize = 10;
// Only the fields that are read, so an answer stays small.
const fields =
  "items(id,volumeInfo(title,authors,publishedDate,industryIdentifiers,imageLinks/thumbnail,maturityRating))";

/**
 * A quota that ran out answers 429 (seen on 2026-11-30), and some Google APIs say it with a 403; a
 * key that is refused is a 403 too. Asking again only fails, so both stop the calls.
 */
export const stopStatuses = [403, 429] as const;
/** How long the search stops asking after a quota answer: the daily one comes back at midnight Pacific. */
const quotaPauseMs = 15 * 60 * 1000;

type SearchResponse = { items?: GoogleBooksVolume[] };

/**
 * Google Books, only as the fallback of the book search when Open Library cannot answer (SAG-67,
 * ADR-073). It is not a `MediaProvider`: its terms forbid building a database or keeping copies of
 * what it returns beyond its cache headers, so it has no `getById` and nothing of it is saved.
 */
export type GoogleBooksClient = {
  search(
    query: string,
    options: {
      signal?: AbortSignal;
      /**
       * Whether the person who searches turned adult material on (SAG-70). Off, Google is asked for
       * books it does not rate mature, and one it rates mature is dropped all the same (ADR-059: a
       * source that rates its titles joins the switch).
       */
      includeAdult: boolean;
    },
  ): Promise<GoogleBook[]>;
};

export function createGoogleBooksClient(http: HttpClient): GoogleBooksClient {
  return {
    async search(query, { signal, includeAdult }) {
      const text = query.trim();
      if (text === "") return [];
      const params = new URLSearchParams({
        q: text,
        printType: "books",
        maxResults: String(pageSize),
        // Google filters its own list, so the page it gives is not cut by us (its branding rules).
        maxAllowedMaturityRating: includeAdult ? "MATURE" : "not-mature",
        fields,
      });
      const data = await http.getJson<SearchResponse>(`${baseUrl}?${params}`, {
        signal,
      });
      return (data.items ?? []).flatMap((volume) => {
        if (!includeAdult && volume.volumeInfo?.maturityRating === "MATURE") {
          return [];
        }
        const book = mapVolume(volume);
        return book ? [book] : [];
      });
    },
  };
}

/**
 * The client with the key of this deployment. The key goes in a header, never in the address, so
 * no log or error that carries an address can show it.
 */
export function createGoogleBooksClientWithKey(
  apiKey: string,
  overrides: Partial<Parameters<typeof createHttpClient>[0]> = {},
): GoogleBooksClient {
  return createGoogleBooksClient(
    createHttpClient({
      provider: "google_books",
      headers: { "X-Goog-Api-Key": apiKey },
      ratePerSecond: 5,
      // A fallback waits for nobody: one try, and the search goes on without it. Its own timeout is
      // under the search's deadline, so a slow Google counts as a failure and opens the circuit.
      retries: 0,
      timeoutMs: 1200,
      stopOnStatus: stopStatuses,
      stopMs: quotaPauseMs,
      ...overrides,
    }),
  );
}
