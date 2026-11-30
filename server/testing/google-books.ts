import { http, HttpResponse } from "msw";

/**
 * Google Books fixtures and handlers for the tests (SAG-67). They follow the volume resource of the
 * API reference (read 2026-11-30), cut down to the fields the adapter asks for. No answer could be
 * recorded yet: without a key Google answers 429 with a quota of 0 (tried 2026-11-30), which is the
 * `quota` answer below.
 */
export const googleBooksBase = "https://www.googleapis.com/books/v1/volumes";

/** A key that is obviously not real. */
export const fakeGoogleBooksKey = "test-google-books-key";

/** Dune, with both of its ISBNs, the second written as Google sends an ISBN-10. */
export const duneVolume = {
  id: "B1hSG45JCX4C",
  volumeInfo: {
    title: "Dune",
    authors: ["Frank Herbert"],
    publishedDate: "1990-09-01",
    maturityRating: "NOT_MATURE",
    industryIdentifiers: [
      { type: "ISBN_13", identifier: "9780441172719" },
      { type: "ISBN_10", identifier: "0441172717" },
    ],
    imageLinks: {
      smallThumbnail:
        "http://books.google.com/books/content?id=B1hSG45JCX4C&printsec=frontcover&img=1&zoom=5&source=gbs_api",
      thumbnail:
        "http://books.google.com/books/content?id=B1hSG45JCX4C&printsec=frontcover&img=1&zoom=1&source=gbs_api",
    },
  },
};

/** A book Open Library does not hold, with an ISBN and no cover. */
export const rareVolume = {
  id: "rArE_book-01",
  volumeInfo: {
    title: "Un libro raro",
    authors: ["Autora Desconocida"],
    publishedDate: "2019",
    industryIdentifiers: [{ type: "ISBN_13", identifier: "9786071234568" }],
  },
};

/** A volume with no ISBN: only an identifier of a library. */
export const noIsbnVolume = {
  id: "NoIsbn_00001",
  volumeInfo: {
    title: "Apuntes sin ISBN",
    industryIdentifiers: [{ type: "OTHER", identifier: "UOM:39015000000000" }],
  },
};

export type SeenRequest = { url: URL; headers: Headers };

/**
 * The search of volumes. A query of `quota` answers what Google sends when the daily quota ran out,
 * `broken` a 503, and `nothing` an answer with no items (Google leaves the list out).
 */
export function googleBooksHandlers(seen: SeenRequest[] = []) {
  return [
    http.get(googleBooksBase, ({ request }) => {
      seen.push({ url: new URL(request.url), headers: request.headers });
      const q = new URL(request.url).searchParams.get("q") ?? "";
      if (q === "quota") {
        return HttpResponse.json(
          {
            error: {
              code: 429,
              message: "Quota exceeded for quota metric 'Queries'.",
              status: "RESOURCE_EXHAUSTED",
            },
          },
          { status: 429 },
        );
      }
      if (q === "broken") return new HttpResponse(null, { status: 503 });
      // A book Google rates mature, sent whatever was asked, so the client's own guard is tried.
      if (q === "mature") {
        return HttpResponse.json({
          kind: "books#volumes",
          totalItems: 2,
          items: [
            duneVolume,
            {
              id: "Mature_00001",
              volumeInfo: {
                title: "Un libro maduro",
                maturityRating: "MATURE",
              },
            },
          ],
        });
      }
      if (q === "nothing") {
        return HttpResponse.json({ kind: "books#volumes", totalItems: 0 });
      }
      return HttpResponse.json({
        kind: "books#volumes",
        totalItems: 3,
        items: [duneVolume, rareVolume, noIsbnVolume],
      });
    }),
  ];
}
