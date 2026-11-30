import { describe, expect, it, vi } from "vitest";

import { providerUserAgent } from "../providers/http";
import {
  allowedKeeping,
  maxImageBytes,
  missCacheSeconds,
  serveImage,
} from "./proxy";

function fakeCache() {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (request: Request) => store.get(request.url)?.clone()),
    put: vi.fn(async (request: Request, response: Response) => {
      store.set(request.url, response);
    }),
  };
  return { cache: cache as unknown as Cache, store, spy: cache };
}

const jpeg = (body = "image-bytes", headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "Content-Type": "image/jpeg", ...headers } });

function deps(overrides: {
  fetch?: typeof fetch;
  cache?: Cache | null;
  allow?: () => Promise<boolean>;
}) {
  return {
    cache: overrides.cache ?? null,
    allow: overrides.allow ?? (async () => true),
    fetch: overrides.fetch ?? (async () => jpeg()),
  };
}

describe("serveImage", () => {
  it("fetches the image from the provider and sends it with a day of cache", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jpeg("poster"));

    const response = await serveImage(
      deps({ fetch: fetcher }),
      "tmdb",
      "w342",
      "a.jpg",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(await response.text()).toBe("poster");
    const [address, init] = fetcher.mock.calls[0] ?? [];
    expect(address).toBe("https://image.tmdb.org/t/p/w342/a.jpg");
    // The request carries nothing of the visitor, and a redirect is not followed.
    expect(init).toMatchObject({ redirect: "manual" });
    expect(init?.headers).toBeUndefined();
  });

  it("never calls the provider for a request that is not on the list", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const allow = vi.fn(async () => true);

    for (const [provider, size, file] of [
      ["evil", "w342", "a.jpg"],
      ["tmdb", "w1", "a.jpg"],
      ["tmdb", "w342", "../../etc/passwd"],
    ] as const) {
      const response = await serveImage(
        deps({ fetch: fetcher, allow }),
        provider,
        size,
        file,
      );
      expect(response.status).toBe(404);
    }

    expect(fetcher).not.toHaveBeenCalled();
    // A refused request does not use up the limit either.
    expect(allow).not.toHaveBeenCalled();
  });

  it("answers from the cache without calling the provider or counting against the limit", async () => {
    const { cache } = fakeCache();
    const fetcher = vi.fn<typeof fetch>(async () => jpeg());
    const allow = vi.fn(async () => true);
    const options = deps({ cache, fetch: fetcher, allow });

    await serveImage(options, "tmdb", "w185", "a.jpg");
    const second = await serveImage(options, "tmdb", "w185", "a.jpg");

    expect(second.status).toBe(200);
    expect(second.headers.get("Cache-Control")).toBe("public, max-age=86400");
    // A copy whose headers can be changed: the Worker adds the security headers to it.
    expect(() => second.headers.set("X-Test", "1")).not.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(allow).toHaveBeenCalledTimes(1);
  });

  it("keeps a copy for each size apart", async () => {
    const { cache, store } = fakeCache();

    await serveImage(deps({ cache }), "tmdb", "w185", "a.jpg");
    await serveImage(deps({ cache }), "tmdb", "w342", "a.jpg");

    expect(store.size).toBe(2);
  });

  it("answers 429 when the limit is used up, and keeps nothing", async () => {
    const { cache, spy } = fakeCache();
    const fetcher = vi.fn<typeof fetch>();

    const response = await serveImage(
      deps({ cache, fetch: fetcher, allow: async () => false }),
      "tmdb",
      "w342",
      "a.jpg",
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(fetcher).not.toHaveBeenCalled();
    expect(spy.put).not.toHaveBeenCalled();
  });

  it("answers 404 when the provider has no such image, and remembers it for a short time (SAG-186)", async () => {
    const { cache, spy } = fakeCache();
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 404 }),
    );
    const limit = vi.fn(async () => true);

    const first = await serveImage(
      deps({ cache, fetch: fetcher, allow: limit }),
      "tmdb",
      "w342",
      "gone.jpg",
    );
    const second = await serveImage(
      deps({ cache, fetch: fetcher, allow: limit }),
      "tmdb",
      "w342",
      "gone.jpg",
    );

    expect(first.status).toBe(404);
    expect(first.headers.get("Cache-Control")).toBe(
      `public, max-age=${missCacheSeconds}`,
    );
    expect(spy.put).toHaveBeenCalledTimes(1);
    // The second ask never reaches the provider or the limit.
    expect(second.status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "a redirect to another host",
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://evil.example/a.jpg" },
        }),
    ],
    ["a provider error", async () => new Response("oops", { status: 500 })],
    [
      "something that is not an image",
      async () =>
        new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    ],
    [
      "an image type we do not serve",
      async () =>
        new Response("<svg/>", {
          headers: { "Content-Type": "image/svg+xml" },
        }),
    ],
    ["an empty body", async () => jpeg("")],
    [
      "a size announced as too big",
      async () => jpeg("x", { "Content-Length": String(maxImageBytes + 1) }),
    ],
    [
      "a body that is too big without announcing it",
      async () => jpeg("x".repeat(maxImageBytes + 1)),
    ],
    [
      "a body of many chunks that is too big without announcing it",
      async () => {
        const chunk = new Uint8Array(65_536);
        let sent = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += 1;
              // Endless: reading it all would never finish.
              if (sent > 10_000) return controller.close();
              controller.enqueue(chunk);
            },
          }),
          { headers: { "Content-Type": "image/jpeg" } },
        );
      },
    ],
    [
      "a network failure",
      async () => {
        throw new TypeError("network");
      },
    ],
  ])("answers 502 for %s", async (_name, fetcher) => {
    const response = await serveImage(
      deps({ fetch: fetcher as typeof fetch }),
      "tmdb",
      "w342",
      "a.jpg",
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("still answers when the cache does not work", async () => {
    const broken = {
      match: async () => {
        throw new Error("cache down");
      },
      put: async () => {
        throw new Error("cache down");
      },
    } as unknown as Cache;

    const response = await serveImage(
      deps({ cache: broken }),
      "tmdb",
      "w342",
      "a.jpg",
    );

    expect(response.status).toBe(200);
  });
});

describe("serveImage with redirects (Open Library covers)", () => {
  const redirect = (location: string) =>
    new Response(null, { status: 302, headers: { Location: location } });

  it("follows the cover to archive.org and to its server, and serves the image", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        redirect("https://archive.org/download/m_covers_0011/a.zip/1-M.jpg"),
      )
      .mockResolvedValueOnce(
        redirect("https://ia801604.us.archive.org/view_archive.php?file=1.jpg"),
      )
      .mockResolvedValueOnce(jpeg("cover"));

    const response = await serveImage(
      deps({ fetch: fetcher }),
      "open_library",
      "w185",
      "11481354.jpg",
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("cover");
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://covers.openlibrary.org/b/id/11481354-M.jpg",
      "https://archive.org/download/m_covers_0011/a.zip/1-M.jpg",
      "https://ia801604.us.archive.org/view_archive.php?file=1.jpg",
    ]);
    // The runtime must not follow it by itself.
    expect(
      fetcher.mock.calls.every(([, init]) => init?.redirect === "manual"),
    ).toBe(true);
  });

  it.each([
    ["a host that is not archive.org", "https://evil.example/a.jpg"],
    ["plain http", "http://archive.org/a.jpg"],
    ["a private address", "https://127.0.0.1/a.jpg"],
  ])("refuses a redirect to %s", async (_name, location) => {
    const fetcher = vi.fn<typeof fetch>(async () => redirect(location));

    const response = await serveImage(
      deps({ fetch: fetcher }),
      "open_library",
      "w185",
      "11481354.jpg",
    );

    expect(response.status).toBe(502);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("gives up after three redirects, and on a redirect with no address", async () => {
    const loop = vi.fn<typeof fetch>(async () =>
      redirect("https://archive.org/again.jpg"),
    );
    const noAddress = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 302 }),
    );

    const looped = await serveImage(
      deps({ fetch: loop }),
      "open_library",
      "w185",
      "1.jpg",
    );
    const empty = await serveImage(
      deps({ fetch: noAddress }),
      "open_library",
      "w185",
      "1.jpg",
    );

    expect(looped.status).toBe(502);
    expect(loop).toHaveBeenCalledTimes(4);
    expect(empty.status).toBe(502);
  });
});

describe("serveImage for MangaDex covers", () => {
  const manga = "b00acc54-2bf1-440e-8f33-da87227d82d6";
  const file = `${manga}_fac369b9-c8f3-4fa2-b9da-f2fab0a9ca35.png`;

  it("sends the User-Agent, no cookies, and asks for the thumbnail", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jpeg("cover"));

    const response = await serveImage(
      { ...deps({ fetch: fetcher }), spacing: new Map() },
      "mangadex",
      "w185",
      file,
    );

    expect(response.status).toBe(200);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `https://uploads.mangadex.org/covers/${manga}/fac369b9-c8f3-4fa2-b9da-f2fab0a9ca35.png.256.jpg`,
    );
    expect(init?.headers).toEqual({ "User-Agent": providerUserAgent });
    expect(init?.redirect).toBe("manual");
  });

  it("does not send a User-Agent to a provider that did not ask for one", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jpeg());

    await serveImage(deps({ fetch: fetcher }), "tmdb", "w342", "a.jpg");

    expect(fetcher.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it("spaces the calls to stay under the limit of the provider", async () => {
    const sleeps: number[] = [];
    const common = {
      ...deps({ fetch: async () => jpeg("cover") }),
      spacing: new Map<string, number>(),
      now: () => 10_000,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
    };

    for (let i = 0; i < 4; i += 1) {
      await serveImage(common, "mangadex", "w185", file);
    }

    // 4 calls a second: a quarter of a second between turns, the first one at once.
    expect(sleeps).toEqual([250, 500, 750]);
  });

  it("asks to come back when the wait would be too long, and calls nobody", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jpeg());
    const spacing = new Map([["mangadex", 10_000 + 3_500]]);

    const response = await serveImage(
      { ...deps({ fetch: fetcher }), spacing, now: () => 10_000 },
      "mangadex",
      "w185",
      file,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("serves from the cache without taking a turn", async () => {
    const { cache } = fakeCache();
    const spacing = new Map<string, number>();
    const first = deps({ cache, fetch: async () => jpeg("cover") });

    await serveImage({ ...first, spacing }, "mangadex", "w185", file);
    const turnsAfterFirst = spacing.get("mangadex");
    await serveImage({ ...first, spacing }, "mangadex", "w185", file);

    expect(spacing.get("mangadex")).toBe(turnsAfterFirst);
  });

  it("does not serve the cover of a removed title, even one in the cache", async () => {
    const { cache, store } = fakeCache();
    const fetcher = vi.fn<typeof fetch>(async () => jpeg("cover"));
    const common = { ...deps({ cache, fetch: fetcher }), spacing: new Map() };
    await serveImage(common, "mangadex", "w185", file);
    expect(store.size).toBe(1);

    const response = await serveImage(
      { ...common, removed: new Set([`mangadex:${manga}`]) },
      "mangadex",
      "w185",
      file,
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not follow a redirect, which MangaDex does not use", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://archive.org/a.jpg" },
        }),
    );

    const response = await serveImage(
      { ...deps({ fetch: fetcher }), spacing: new Map() },
      "mangadex",
      "w185",
      file,
    );

    expect(response.status).toBe(502);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("a cover of Google Books (SAG-67, ADR-073)", () => {
  it("asks Google for the thumbnail of the volume, and keeps it only as long and as privately as Google says", async () => {
    const { cache, spy } = fakeCache();
    const fetcher = vi.fn<typeof fetch>(async () =>
      jpeg("cover", { "Cache-Control": "private, max-age=86400" }),
    );

    const response = await serveImage(
      deps({ fetch: fetcher, cache }),
      "google_books",
      "w92",
      "B1hSG45JCX4C.jpg",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "private, max-age=86400",
    );
    expect(await response.text()).toBe("cover");
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://books.google.com/books/content?id=B1hSG45JCX4C&printsec=frontcover&img=1&zoom=1",
    );
    // Private: the cache every visitor shares keeps nothing.
    expect(spy.put).not.toHaveBeenCalled();
  });

  it("keeps nothing when Google sends no cache header, never more than a day, and never in the shared cache", async () => {
    const { cache, spy } = fakeCache();
    const answers = [
      [{}, "no-store"],
      [{ "Cache-Control": "public, max-age=600" }, "private, max-age=600"],
      [{ "Cache-Control": "public, max-age=999999" }, "private, max-age=86400"],
    ] as const;
    for (const [headers, expected] of answers) {
      const response = await serveImage(
        deps({ fetch: async () => jpeg("cover", headers), cache }),
        "google_books",
        "w92",
        "B1hSG45JCX4C.jpg",
      );
      expect(response.headers.get("Cache-Control")).toBe(expected);
    }
    expect(spy.put).not.toHaveBeenCalled();
  });

  it("serves no other file name", async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const file of [
      "B1hSG45JCX4C.png",
      "short.jpg",
      "B1hSG45JCX4C&x=1.jpg",
    ]) {
      const response = await serveImage(
        deps({ fetch: fetcher }),
        "google_books",
        "w92",
        file,
      );
      expect(response.status).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("allowedKeeping", () => {
  it.each([
    [null, { seconds: 0, shared: false }],
    ["", { seconds: 0, shared: false }],
    ["public", { seconds: 0, shared: false }],
    ["no-store, max-age=600", { seconds: 0, shared: false }],
    ["max-age=600, no-cache", { seconds: 0, shared: false }],
    ["Private, Max-Age=600", { seconds: 600, shared: false }],
    ["public, max-age=600", { seconds: 600, shared: true }],
    ["max-age=172800", { seconds: 86400, shared: true }],
    ["max-age=-1", { seconds: 0, shared: false }],
    ["s-maxage=600", { seconds: 0, shared: false }],
  ])("reads %j", (header, expected) => {
    expect(allowedKeeping(header)).toEqual(expected);
  });
});
