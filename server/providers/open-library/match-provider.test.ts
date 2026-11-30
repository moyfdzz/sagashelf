import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { mswServer } from "../../testing/msw";
import { openLibraryBase } from "../../testing/open-library";
import { bookMatchCallsMax, type MatchRequest } from "../types";
import { createOpenLibraryProviderWithDefaults } from ".";

const fast = { sleep: async () => undefined, retries: 1 };

const dune = {
  key: "/works/OL893414W",
  title: "Dune",
  author_name: ["Frank Herbert"],
  first_publish_year: 1965,
  edition_count: 155,
};

/** Answers every search with `answer` (a status refuses it) and keeps the addresses asked. */
function setup(answer: (url: URL) => object | number) {
  const seen: URL[] = [];
  mswServer.use(
    http.get(`${openLibraryBase}/search.json`, ({ request }) => {
      const url = new URL(request.url);
      seen.push(url);
      const body = answer(url);
      return typeof body === "number"
        ? new HttpResponse(null, { status: body })
        : HttpResponse.json(body);
    }),
  );
  return { provider: createOpenLibraryProviderWithDefaults(fast), seen };
}

const ask = (
  provider: ReturnType<typeof setup>["provider"],
  request: MatchRequest,
  locale: "es" | "en" = "es",
) => provider.matchByName?.(request, { locale });

describe("matchByName of the Open Library provider (SAG-297)", () => {
  it("asks one search with the whole name in the person's language, with the edition that matched", async () => {
    const { provider, seen } = setup(() => ({ docs: [dune] }));

    const id = await ask(provider, {
      kind: "book",
      title: " Dune ",
      author: "Frank Herbert",
      year: null,
    });

    expect(id).toBe("OL893414W");
    expect(seen).toHaveLength(1);
    const sent = seen[0]?.searchParams;
    expect(sent?.get("q")).toBe("Dune");
    expect(sent?.get("lang")).toBe("es");
    expect(sent?.get("limit")).toBe("10");
    expect(sent?.get("fields")?.split(",")).toEqual(
      expect.arrayContaining(["editions", "editions.title", "author_name"]),
    );
  });

  it("asks the title field, with the author, when Open Library refuses the whole text", async () => {
    const kingIt = {
      ...dune,
      key: "/works/OL81613W",
      title: "It",
      author_name: ["Stephen King"],
      first_publish_year: 1986,
    };
    const { provider, seen } = setup((url) =>
      url.searchParams.has("q") ? 422 : { docs: [kingIt] },
    );

    const id = await ask(provider, {
      kind: "book",
      title: "It",
      author: "Stephen King",
      year: 1986,
    });

    expect(id).toBe("OL81613W");
    expect(seen).toHaveLength(bookMatchCallsMax);
    expect(seen[1]?.searchParams.get("title")).toBe("It");
    expect(seen[1]?.searchParams.get("author")).toBe("Stephen King");
  });

  it("asks the title field alone when there is no author", async () => {
    const { provider, seen } = setup((url) =>
      url.searchParams.has("q") ? 422 : { docs: [] },
    );

    await ask(provider, {
      kind: "book",
      title: "It",
      author: null,
      year: 1986,
    });

    expect(seen[1]?.searchParams.has("author")).toBe(false);
  });

  it("lets any other failure through, so the queue tries again later", async () => {
    const { provider, seen } = setup(() => 404);

    await expect(
      ask(provider, { kind: "book", title: "Dune", author: null, year: 1965 }),
    ).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("asks nothing for another kind, an empty name, or a book with neither author nor year", async () => {
    const { provider, seen } = setup(() => ({ docs: [dune] }));

    expect(
      await ask(provider, { kind: "manga", title: "Dune", year: 1965 }),
    ).toBeNull();
    expect(
      await ask(provider, {
        kind: "book",
        title: "  ",
        author: "Herbert",
        year: null,
      }),
    ).toBeNull();
    expect(
      await ask(provider, {
        kind: "book",
        title: "Dune",
        author: null,
        year: null,
      }),
    ).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
