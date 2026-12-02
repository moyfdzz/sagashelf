import { describe, expect, it } from "vitest";

import { entryBackPath, entryPage, libraryBackPath, returnPath } from "./back";

const origin = "https://sagashelf.app";
const fallback = "/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

describe("returnPath", () => {
  it("goes back to a title page", () => {
    expect(
      returnPath(`${origin}/media/series/the-pitt-01a17ed1`, origin, fallback),
    ).toBe("/media/series/the-pitt-01a17ed1");
  });

  it("goes back to the library as it was, with its filters and pages", () => {
    expect(
      returnPath(
        `${origin}/library?type=book&q=dune&completed_page=2`,
        origin,
        fallback,
      ),
    ).toBe("/library?type=book&q=dune&completed_page=2");
    expect(returnPath(`${origin}/library`, origin, fallback)).toBe("/library");
  });

  it("keeps only the path of a title page, never its query or its fragment", () => {
    expect(
      returnPath(
        `${origin}/media/movie/matrix-1?next=https://evil.example#x`,
        origin,
        fallback,
      ),
    ).toBe("/media/movie/matrix-1");
  });

  it("goes to the fallback without a Referer, or with one that is not an address", () => {
    expect(returnPath(null, origin, fallback)).toBe(fallback);
    expect(returnPath("", origin, fallback)).toBe(fallback);
    expect(returnPath("not an address", origin, fallback)).toBe(fallback);
  });

  it("goes to the fallback from any other page, however much it looks like ours", () => {
    for (const referer of [
      `${origin}/`,
      `${origin}/search?q=dune`,
      `${origin}/settings/profile`,
      `${origin}/media/podcast/x-1`,
      `${origin}/media/series/`,
      `${origin}/media/series/Bad_Words-1`,
      `${origin}/media/series/a/b`,
      `${origin}/media/series/${"x".repeat(200)}`,
      `${origin}/medianew/series/x-1`,
      `${origin}/library/${fallback.split("/")[2]}`,
      "https://evil.example/media/series/the-pitt-1",
      "http://sagashelf.app/media/series/the-pitt-1",
      "https://sagashelf.app.evil.example/library",
      "javascript:alert(1)",
    ]) {
      expect(returnPath(referer, origin, fallback)).toBe(fallback);
    }
  });
});

describe("entryPage (SAG-294)", () => {
  it("is the entry of an id, and the library for anything that is not one", () => {
    expect(entryPage("0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f")).toBe(
      "/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    );
    // In lowercase, as `entryBackPath` writes the same page.
    expect(entryPage("0199A3C2-7D4E-7B1A-8C3F-1A2B3C4D5E6F")).toBe(
      "/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    );
    expect(entryPage(undefined)).toBe("/library");
    expect(entryPage("nope")).toBe("/library");
    expect(entryPage("//evil.example")).toBe("/library");
  });
});

describe("libraryBackPath", () => {
  it("goes back to the library as the person left it, pages included", () => {
    expect(
      libraryBackPath(
        `${origin}/library?type=series&q=the+pitt&sort=score&view=grid&paused_page=2`,
        origin,
      ),
    ).toBe(
      "/library?type=series&q=the+pitt&sort=score&view=grid&paused_page=2",
    );
  });

  it("goes to the plain library when it had nothing", () => {
    expect(libraryBackPath(`${origin}/library`, origin)).toBe("/library");
    expect(libraryBackPath(`${origin}/library?`, origin)).toBe("/library");
  });

  it("goes back to the library with the entries that were not scored", () => {
    expect(
      libraryBackPath(`${origin}/library?type=series&score=none`, origin),
    ).toBe("/library?type=series&score=none");
    // Only that exact word counts.
    expect(libraryBackPath(`${origin}/library?score=NONE`, origin)).toBe(
      "/library",
    );
  });

  it("ignores a value the library would ignore, as the page does", () => {
    expect(
      libraryBackPath(
        `${origin}/library?type=evil&year=20x6&score=11&sort=bogus&completed_page=abc`,
        origin,
      ),
    ).toBe("/library");
  });

  it("reads only what the library page knows, never anything else the address had", () => {
    expect(
      libraryBackPath(
        `${origin}/library?type=book&next=https://evil.example&x=%3Cscript%3E#frag`,
        origin,
      ),
    ).toBe("/library?type=book");
  });

  it("cuts a search text that is too long, like the page", () => {
    const back = libraryBackPath(
      `${origin}/library?q=${"x".repeat(150)}`,
      origin,
    );

    expect(back).toBe(`/library?q=${"x".repeat(100)}`);
  });

  it("has none without a Referer or with one that is not an address", () => {
    expect(libraryBackPath(null, origin)).toBeNull();
    expect(libraryBackPath("", origin)).toBeNull();
    expect(libraryBackPath("not an address", origin)).toBeNull();
  });

  it("has none when the person did not come from the library", () => {
    for (const referer of [
      `${origin}/`,
      `${origin}/search?q=dune`,
      `${origin}/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f`,
      `${origin}/library/`,
      `${origin}/libraryx`,
      `${origin}/library-evil?type=book`,
      `${origin}/xlibrary`,
      `${origin}/?next=/library`,
      "https://evil.example/library?type=book",
      "http://sagashelf.app/library",
      "https://sagashelf.app.evil.example/library",
      "javascript:alert(1)",
    ]) {
      expect(libraryBackPath(referer, origin)).toBeNull();
    }
  });
});

describe("entryBackPath", () => {
  const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

  it("goes back to the entry the person came from", () => {
    expect(entryBackPath(`${origin}/library/${id}`, origin)).toBe(
      `/library/${id}`,
    );
  });

  it("writes the id in lowercase and keeps nothing else of the address", () => {
    expect(
      entryBackPath(
        `${origin}/library/${id.toUpperCase()}?next=https://evil.example#x`,
        origin,
      ),
    ).toBe(`/library/${id}`);
  });

  it("has none for an id that is not an id, or a longer path", () => {
    for (const referer of [
      `${origin}/library/abc`,
      `${origin}/library/${id}/step`,
      `${origin}/library/${id}/`,
      `${origin}/library/${id}x`,
      `${origin}/library/..%2F${id}`,
      `${origin}/library/%3Cscript%3E`,
      `${origin}/library`,
      `${origin}/library/`,
    ]) {
      expect(entryBackPath(referer, origin)).toBeNull();
    }
  });

  it("has none from the search, a title page, another site or no Referer", () => {
    for (const referer of [
      null,
      "",
      "not an address",
      `${origin}/search?q=dune`,
      `${origin}/media/series/the-pitt-${id}`,
      `https://evil.example/library/${id}`,
      `http://sagashelf.app/library/${id}`,
    ]) {
      expect(entryBackPath(referer, origin)).toBeNull();
    }
  });
});
