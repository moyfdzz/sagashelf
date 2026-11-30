import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { mswServer } from "../../testing/msw";
import { mangadexBase } from "../../testing/mangadex";
import { mangaMatchCallsMax } from "../types";
import { createMangadexProviderWithDefaults } from ".";

const fast = { sleep: async () => undefined, retries: 1 };

const titanId = "304ceac3-8cdb-4fe7-acf7-2b6ff7a60613";
const copyId = "a1c7c817-4e59-43b7-9365-09675a149a6f";

const titan = (id: string, contentRating = "safe") => ({
  id,
  attributes: {
    title: { "ja-ro": "Shingeki no Kyojin" },
    altTitles: [{ en: "Attack on Titan" }],
    year: 2009,
    contentRating,
  },
});

function setup(list: object[] | number, removed?: ReadonlySet<string>) {
  const seen: URL[] = [];
  mswServer.use(
    http.get(`${mangadexBase}/manga`, ({ request }) => {
      seen.push(new URL(request.url));
      return typeof list === "number"
        ? new HttpResponse(null, { status: list })
        : HttpResponse.json({ data: list });
    }),
  );
  return { provider: createMangadexProviderWithDefaults(fast, removed), seen };
}

const ask = (
  provider: ReturnType<typeof setup>["provider"],
  title = "Attack on Titan",
  year = 2009,
) => provider.matchByName?.({ kind: "manga", title, year }, { locale: "es" });

describe("matchByName of the MangaDex provider (SAG-297)", () => {
  it("asks one search of that year, by relevance, without adult ratings or extra records", async () => {
    const { provider, seen } = setup([titan(titanId)]);

    expect(await ask(provider, " Attack on Titan ")).toBe(titanId);

    expect(seen).toHaveLength(mangaMatchCallsMax);
    const sent = seen[0]?.searchParams;
    expect(sent?.get("title")).toBe("Attack on Titan");
    expect(sent?.get("year")).toBe("2009");
    expect(sent?.get("limit")).toBe("10");
    expect(sent?.get("order[relevance]")).toBe("desc");
    expect(sent?.getAll("contentRating[]")).toEqual(["safe", "suggestive"]);
    expect(sent?.has("includes[]")).toBe(false);
  });

  it("leaves out an adult manga that came anyway, and a removed one", async () => {
    expect(await ask(setup([titan(titanId, "erotica")]).provider)).toBeNull();
    expect(
      await ask(
        setup([titan(titanId)], new Set([`mangadex:${titanId}`])).provider,
      ),
    ).toBeNull();
    // Without them, the one left is not a tie any more.
    expect(
      await ask(
        setup([titan(titanId), titan(copyId, "pornographic")]).provider,
      ),
    ).toBe(titanId);
    expect(
      await ask(
        setup([titan(titanId), titan(copyId)], new Set([`mangadex:${copyId}`]))
          .provider,
      ),
    ).toBe(titanId);
  });

  it("lets a failure through, so the queue tries again later", async () => {
    await expect(ask(setup(500).provider)).rejects.toThrow();
  });

  it("asks nothing for another kind or an empty name", async () => {
    const { provider, seen } = setup([titan(titanId)]);

    expect(
      await provider.matchByName?.(
        { kind: "book", title: "Attack on Titan", author: null, year: 2009 },
        { locale: "es" },
      ),
    ).toBeNull();
    expect(await ask(provider, "  ")).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
