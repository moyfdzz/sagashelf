import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import {
  fakeGoogleBooksKey,
  googleBooksBase,
  googleBooksHandlers,
  type SeenRequest,
} from "../../testing/google-books";
import { mswServer } from "../../testing/msw";
import { ProviderError, providerUserAgent } from "../http";
import { createGoogleBooksClientWithKey, googleBooksPage } from ".";
import { mapVolume } from "./map";

const off = { includeAdult: false };

function setup(seen: SeenRequest[] = []) {
  mswServer.use(...googleBooksHandlers(seen));
  return createGoogleBooksClientWithKey(fakeGoogleBooksKey, {
    sleep: async () => undefined,
  });
}

describe("the Google Books client (contract, SAG-67)", () => {
  it("finds books in the order Google gives them", async () => {
    const books = await setup().search("dune", off);

    expect(books).toEqual([
      {
        volumeId: "B1hSG45JCX4C",
        title: "Dune",
        authors: ["Frank Herbert"],
        year: 1990,
        // Both identifiers are the same book: one ISBN, in 13 digits.
        isbns: ["9780441172719"],
        coverFile: "B1hSG45JCX4C.jpg",
      },
      {
        volumeId: "rArE_book-01",
        title: "Un libro raro",
        authors: ["Autora Desconocida"],
        year: 2019,
        isbns: ["9786071234568"],
        coverFile: null,
      },
      {
        volumeId: "NoIsbn_00001",
        title: "Apuntes sin ISBN",
        authors: [],
        year: null,
        isbns: [],
        coverFile: null,
      },
    ]);
  });

  it("sends the key in a header, never in the address", async () => {
    const seen: SeenRequest[] = [];
    await setup(seen).search("  dune  ", off);

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.headers.get("X-Goog-Api-Key")).toBe(fakeGoogleBooksKey);
    expect(request?.headers.get("User-Agent")).toBe(providerUserAgent);
    expect(request?.url.href).not.toContain(fakeGoogleBooksKey);
    expect(request?.url.searchParams.get("key")).toBeNull();
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      q: "dune",
      printType: "books",
      maxResults: "10",
      maxAllowedMaturityRating: "not-mature",
      fields:
        "items(id,volumeInfo(title,authors,publishedDate,industryIdentifiers,imageLinks/thumbnail,maturityRating))",
    });
  });

  it("asks for mature books only for a person with adult material on, and drops one Google sends anyway", async () => {
    const seen: SeenRequest[] = [];
    const client = setup(seen);

    const off = await client.search("mature", { includeAdult: false });
    const on = await client.search("mature", { includeAdult: true });

    expect(off.map((book) => book.title)).toEqual(["Dune"]);
    expect(on.map((book) => book.title)).toEqual(["Dune", "Un libro maduro"]);
    expect(
      seen.map((request) =>
        request.url.searchParams.get("maxAllowedMaturityRating"),
      ),
    ).toEqual(["not-mature", "MATURE"]);
  });

  it("answers an empty text without asking", async () => {
    const seen: SeenRequest[] = [];

    expect(await setup(seen).search("   ", off)).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it("reads an answer with no items as no books", async () => {
    expect(await setup().search("nothing", off)).toEqual([]);
  });

  it("fails with a provider error when Google does not answer", async () => {
    await expect(setup().search("broken", off)).rejects.toMatchObject({
      provider: "google_books",
      kind: "http",
      status: 503,
    });
  });

  it.each([403, 429])(
    "stops asking after a %i, with no retry",
    async (status) => {
      let sent = 0;
      mswServer.use(
        http.get(googleBooksBase, () => {
          sent += 1;
          return HttpResponse.json({}, { status });
        }),
      );
      const client = createGoogleBooksClientWithKey(fakeGoogleBooksKey, {
        sleep: async () => undefined,
      });

      await expect(client.search("dune", off)).rejects.toMatchObject({
        status,
      });
      await expect(client.search("dune", off)).rejects.toMatchObject({
        kind: "circuit_open",
      });
      expect(sent).toBe(1);
    },
  );

  it("gives up on a slow answer by itself, so a slow Google opens the circuit", async () => {
    let sent = 0;
    mswServer.use(
      http.get(googleBooksBase, async () => {
        sent += 1;
        await new Promise((resolve) => setTimeout(resolve, 200));
        return HttpResponse.json({ items: [] });
      }),
    );
    const client = createGoogleBooksClientWithKey(fakeGoogleBooksKey, {
      sleep: async () => undefined,
      timeoutMs: 20,
      failureThreshold: 2,
    });

    for (let i = 0; i < 2; i += 1) {
      await expect(client.search("dune", off)).rejects.toMatchObject({
        kind: "timeout",
      });
    }
    await expect(client.search("dune", off)).rejects.toMatchObject({
      kind: "circuit_open",
    });
    expect(sent).toBe(2);
  });

  it("gives up before the 1.5 seconds the search waits for it", async () => {
    mswServer.use(
      http.get(googleBooksBase, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1400));
        return HttpResponse.json({ items: [] });
      }),
    );
    const client = createGoogleBooksClientWithKey(fakeGoogleBooksKey);

    await expect(client.search("dune", off)).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("stops asking once the quota ran out, until the pause is over", async () => {
    const seen: SeenRequest[] = [];
    let now = 0;
    mswServer.use(...googleBooksHandlers(seen));
    const client = createGoogleBooksClientWithKey(fakeGoogleBooksKey, {
      sleep: async () => undefined,
      now: () => now,
    });

    await expect(client.search("quota", off)).rejects.toMatchObject({
      kind: "http",
      status: 429,
    });
    // Asked once: a quota answer is not retried.
    expect(seen).toHaveLength(1);

    await expect(client.search("dune", off)).rejects.toBeInstanceOf(
      ProviderError,
    );
    await expect(client.search("dune", off)).rejects.toMatchObject({
      kind: "circuit_open",
    });
    expect(seen).toHaveLength(1);

    now += 15 * 60 * 1000;
    expect(await client.search("dune", off)).toHaveLength(3);
    expect(seen).toHaveLength(2);
  });
});

describe("mapVolume", () => {
  it("leaves out a volume with no id, a strange id or no title", () => {
    expect(mapVolume({ volumeInfo: { title: "Dune" } })).toBeNull();
    expect(
      mapVolume({ id: "../../etc/pw", volumeInfo: { title: "Dune" } }),
    ).toBeNull();
    expect(mapVolume({ id: "B1hSG45JCX4C", volumeInfo: {} })).toBeNull();
    expect(
      mapVolume({ id: "B1hSG45JCX4C", volumeInfo: { title: " \u0000 " } }),
    ).toBeNull();
  });

  it("drops an ISBN with a wrong check digit and a year no table takes", () => {
    const book = mapVolume({
      id: "B1hSG45JCX4C",
      volumeInfo: {
        title: "Dune",
        publishedDate: "0999",
        industryIdentifiers: [
          { type: "ISBN_13", identifier: "9780441172710" },
          { type: "ISBN_10", identifier: "0-441-17271-7" },
        ],
      },
    });

    expect(book).toMatchObject({ year: null, isbns: ["9780441172719"] });
  });

  it("reads only the identifiers Google marks as ISBNs", () => {
    const book = mapVolume({
      id: "B1hSG45JCX4C",
      volumeInfo: {
        title: "Dune",
        industryIdentifiers: [
          { type: "OTHER", identifier: "9780441172719" },
          { type: "ISSN", identifier: "0441172717" },
        ],
      },
    });

    expect(book?.isbns).toEqual([]);
  });

  it("cleans the names like every other catalog text", () => {
    const book = mapVolume({
      id: "B1hSG45JCX4C",
      volumeInfo: { title: "Dune\u0007", authors: ["Frank\nHerbert", "  "] },
    });

    expect(book).toMatchObject({ title: "Dune", authors: ["Frank Herbert"] });
  });

  it("builds the page at Google from the id alone", () => {
    expect(googleBooksPage("B1hSG45JCX4C")).toBe(
      "https://books.google.com/books?id=B1hSG45JCX4C",
    );
  });
});
