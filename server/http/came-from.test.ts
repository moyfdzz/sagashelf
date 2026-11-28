import { describe, expect, it } from "vitest";

import { asksForData, cameFrom } from "./came-from";

// A form that only takes a POST: its own address answers a GET with a 405.
const formAddress = "https://sagashelf.app/library/add";

const post = (headers: Record<string, string> = {}) =>
  new Request(formAddress, { method: "POST", headers });

describe("cameFrom", () => {
  it("brings the person back to the page of this site the form was sent from", () => {
    expect(
      cameFrom(
        post({
          Referer: "https://sagashelf.app/media/anime/titanes-abc?tab=2",
        }),
        "/search",
      ),
    ).toBe("https://sagashelf.app/media/anime/titanes-abc?tab=2");
  });

  it("keeps the hash of a page of this site", () => {
    expect(
      cameFrom(post({ Referer: "https://sagashelf.app/lists#mine" }), "/lists"),
    ).toBe("https://sagashelf.app/lists#mine");
  });

  it.each([
    ["no Referer", {}],
    ["a Referer of another site", { Referer: "https://evil.example/search" }],
    [
      "a Referer of this host on another port",
      { Referer: "https://sagashelf.app:8443/search" },
    ],
    ["a Referer over plain http", { Referer: "http://sagashelf.app/search" }],
    ["a Referer that is not a full address", { Referer: "search?q=pitt" }],
    ["a Referer that is only a path", { Referer: "/media/anime/titanes-abc" }],
  ])(
    "falls back to the given page, never to the form's own address, for %s (SAG-291)",
    (_case, headers) => {
      expect(cameFrom(post(headers), "/search")).toBe(
        "https://sagashelf.app/search",
      );
    },
  );

  it("gives the fallback as a full address of this site, whatever the request's path", () => {
    const request = new Request("http://localhost:5173/lists/add", {
      method: "POST",
    });

    expect(cameFrom(request, "/lists")).toBe("http://localhost:5173/lists");
  });

  it("never takes the form's own address as the page it came from, even with a query", () => {
    expect(
      cameFrom(post({ Referer: `${formAddress}?again=1` }), "/search"),
    ).toBe("https://sagashelf.app/search");
  });

  it.each(["//evil.example", "/\\evil.example", "/.//evil.example"])(
    "keeps a fallback that would name another site (%s) on this site",
    (fallback) => {
      const way = new URL(cameFrom(post(), fallback as `/${string}`));

      expect(way.origin).toBe("https://sagashelf.app");
    },
  );
});

describe("asksForData", () => {
  it("is true only for a fetch of the page", () => {
    expect(asksForData(post({ "Sec-Fetch-Dest": "empty" }))).toBe(true);
    expect(asksForData(post({ "Sec-Fetch-Dest": "document" }))).toBe(false);
    expect(asksForData(post())).toBe(false);
  });
});
