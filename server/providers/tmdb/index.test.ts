import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { mswServer } from "../../testing/msw";
import {
  matrix,
  matrixOverviewEn,
  tmdbBase,
  tmdbHandlers,
  type SeenRequest,
} from "../../testing/tmdb";
import { createTmdbProviderWithToken } from ".";

// No pauses between retries, so the tests are quick.
const fast = { sleep: async () => undefined, retries: 1 };

function setup(seen: SeenRequest[] = []) {
  mswServer.use(...tmdbHandlers(seen));
  return createTmdbProviderWithToken("demo-token", fast);
}

describe("the TMDB provider (contract)", () => {
  it("says what it covers and what it must show", () => {
    const provider = setup();

    expect(provider.id).toBe("tmdb");
    expect(provider.capabilities).toEqual({
      types: ["movie", "series", "anime"],
      parts: true,
      trending: true,
      bothLanguagesById: true,
    });
    expect(provider.attribution.notice).toBe(
      "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    );
  });

  it("searches movies and series together and tells anime apart", async () => {
    const provider = setup();

    const items = await provider.search("titan", { locale: "es" });

    expect(items.map((item) => [item.title, item.type])).toEqual([
      ["Matrix", "movie"],
      ["Your Name.", "anime"],
      ["Breaking Bad", "series"],
      ["Ataque a los Titanes", "anime"],
      ["Rick y Morty", "series"],
    ]);
  });

  it("filters by type: anime keeps the anime of both endpoints", async () => {
    const provider = setup();

    const anime = await provider.search("x", { type: "anime", locale: "es" });
    const series = await provider.search("x", { type: "series", locale: "es" });

    expect(anime.map((item) => item.title)).toEqual([
      "Your Name.",
      "Ataque a los Titanes",
    ]);
    expect(series.map((item) => item.title)).toEqual([
      "Breaking Bad",
      "Rick y Morty",
    ]);
  });

  it("asks only the movie endpoint for movies and only the series one for series", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    await provider.search("x", { type: "movie", locale: "en" });
    await provider.search("x", { type: "series", locale: "en" });

    expect(seen.map((request) => request.url.pathname)).toEqual([
      "/3/search/movie",
      "/3/search/tv",
    ]);
  });

  it("sends the token in a header, the language and no adult results", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    await provider.search("la matrix", { type: "movie", locale: "es" });
    await provider.search("the matrix", { type: "movie", locale: "en" });

    expect(seen[0].headers.get("authorization")).toBe("Bearer demo-token");
    expect(seen[0].headers.get("user-agent")).toContain("SagaShelf");
    expect(seen[0].url.searchParams.get("query")).toBe("la matrix");
    expect(seen[0].url.searchParams.get("language")).toBe("es-MX");
    expect(seen[1].url.searchParams.get("language")).toBe("en-US");
    expect(seen[0].url.searchParams.get("include_adult")).toBe("false");
    // The token is never in the address.
    expect(seen[0].url.toString()).not.toContain("demo-token");
  });

  it("does not call TMDB for an empty query", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    expect(await provider.search("   ", { locale: "es" })).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("encodes the query so it cannot add parameters", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    await provider.search("a&api_key=stolen#x", {
      type: "movie",
      locale: "es",
    });

    expect(seen[0].url.searchParams.get("query")).toBe("a&api_key=stolen#x");
    expect(seen[0].url.searchParams.get("api_key")).toBeNull();
  });

  it("gets one title by its id, with its status and its name in the other language", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    const item = await provider.getById("movie/603", { locale: "es" });

    // One request brings the translations too (SAG-49).
    expect(seen).toHaveLength(1);
    expect(seen[0].url.searchParams.get("append_to_response")).toBe(
      "translations",
    );
    expect(item).toMatchObject({
      title: "Matrix",
      // TMDB leaves the English name empty: it is the original title.
      titles: { en: "The Matrix" },
      // And its synopsis in both languages (SAG-295).
      synopsis: { es: matrix.overview, en: matrixOverviewEn },
      type: "movie",
      status: "finished",
      externalId: { provider: "tmdb", id: "movie/603" },
    });
  });

  it("answers null for a title that does not exist or an id that is not ours", async () => {
    const provider = setup();

    expect(await provider.getById("movie/999999", { locale: "es" })).toBeNull();
    expect(await provider.getById("nonsense", { locale: "es" })).toBeNull();
  });

  it("lists seasons and episodes of a series, and none for a movie", async () => {
    const seen: SeenRequest[] = [];
    const provider = setup(seen);

    const parts = await provider.getParts("tv/1429");

    expect(parts.filter((part) => part.kind === "season")).toHaveLength(3);
    expect(parts.filter((part) => part.kind === "episode")).toEqual([
      expect.objectContaining({ number: 1, seasonNumber: 0 }),
      expect.objectContaining({ number: 1, seasonNumber: 1 }),
      expect.objectContaining({ number: 2, seasonNumber: 1 }),
      expect.objectContaining({ number: 1, seasonNumber: 2 }),
    ]);
    // One call for the series and one for all three seasons.
    expect(seen).toHaveLength(2);
    expect(seen[1].url.searchParams.get("append_to_response")).toBe(
      "season/0,season/1,season/2",
    );
    expect(await provider.getParts("movie/603")).toEqual([]);
  });

  it("keeps the seasons of a series when the number of another one cannot be stored (SAG-284)", async () => {
    const provider = setup();
    const asked: (string | null)[] = [];
    mswServer.use(
      http.get(`${tmdbBase}/tv/284`, ({ request }) => {
        const append = new URL(request.url).searchParams.get(
          "append_to_response",
        );
        asked.push(append);
        return HttpResponse.json({
          id: 284,
          seasons: [
            { season_number: 1, name: "One" },
            { name: "No number" },
            { season_number: 1.5, name: "Decimal" },
            { season_number: -1, name: "Negative" },
            { season_number: 3_000_000_000, name: "Huge" },
            { season_number: 1, name: "One again" },
            null,
            "a text",
            { season_number: 2, name: "Two" },
            { season_number: 3, name: "Three" },
            { season_number: 4, name: "Four" },
          ],
          ...(append
            ? {
                "season/1": {
                  season_number: 1,
                  name: "One",
                  episodes: [null, { episode_number: 1, name: "Pilot" }],
                },
                // The detail of a season that does not say its number, or says another one, is
                // still the season that was asked for.
                "season/3": {
                  name: "Three",
                  episodes: [{ episode_number: 1, name: "Third" }],
                },
                "season/4": "not a season",
              }
            : {}),
        });
      }),
    );

    const parts = await provider.getParts("tv/284");

    // Seasons 2 and 4 were not detailed: they still count, without their episodes.
    expect(parts.map((part) => [part.kind, part.number, part.title])).toEqual([
      ["season", 1, "One"],
      ["episode", 1, "Pilot"],
      ["season", 2, "Two"],
      ["season", 3, "Three"],
      ["episode", 1, "Third"],
      ["season", 4, "Four"],
    ]);
    expect(asked).toEqual([null, "season/1,season/2,season/3,season/4"]);
  });

  it("reads trending titles and leaves people out", async () => {
    const provider = setup();

    const all = await provider.trending?.("week", { locale: "es" });
    const anime = await provider.trending?.("day", {
      type: "anime",
      locale: "es",
    });

    expect(all?.map((item) => item.title)).toEqual([
      "Matrix",
      "Ataque a los Titanes",
    ]);
    expect(anime?.map((item) => item.title)).toEqual(["Ataque a los Titanes"]);
  });
});

// TMDB flags adult only on hardcore pornography, which its API terms forbid in an app (ADR-058).
describe("a title TMDB flags adult (SAG-70)", () => {
  const flagged = { ...matrix, id: 604, title: "Flagged", adult: true };

  it("is dropped from a search even if TMDB sends it", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/search/movie`, () =>
        HttpResponse.json({ results: [matrix, flagged] }),
      ),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    const items = await provider.search("x", {
      type: "movie",
      locale: "es",
      includeAdult: true,
    });

    expect(items.map((item) => item.title)).toEqual(["Matrix"]);
  });

  it("is dropped from trending", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/trending/:path/:window`, () =>
        HttpResponse.json({
          results: [
            { ...matrix, media_type: "movie" },
            { ...flagged, media_type: "movie" },
          ],
        }),
      ),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    const items = await provider.trending?.("day", { locale: "es" });

    expect(items?.map((item) => item.title)).toEqual(["Matrix"]);
  });

  it("is not found when opened by its id", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/movie/604`, () => HttpResponse.json(flagged)),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    expect(await provider.getById("movie/604", { locale: "es" })).toBeNull();
  });
});

describe("when TMDB has a problem", () => {
  it("fails with a ProviderError that carries no secret", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/search/movie`, () =>
        HttpResponse.json({ status_message: "demo-token" }, { status: 500 }),
      ),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    const error = await provider
      .search("x", { type: "movie", locale: "es" })
      .catch((caught: Error) => caught);

    expect(error).toMatchObject({ name: "ProviderError", status: 500 });
    expect((error as Error).message).not.toContain("demo-token");
  });

  it("still answers with the series when the movie endpoint is down", async () => {
    // The first handler that matches wins, so the outage goes first.
    mswServer.use(
      http.get(`${tmdbBase}/search/movie`, () =>
        HttpResponse.json({}, { status: 503 }),
      ),
      ...tmdbHandlers(),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    const items = await provider.search("x", { locale: "es" });

    expect(items.map((item) => item.title)).toEqual([
      "Breaking Bad",
      "Ataque a los Titanes",
      "Rick y Morty",
    ]);
  });

  it("fails when both endpoints are down", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/search/:kind`, () =>
        HttpResponse.json({}, { status: 503 }),
      ),
    );
    const provider = createTmdbProviderWithToken("demo-token", fast);

    await expect(provider.search("x", { locale: "es" })).rejects.toMatchObject({
      name: "ProviderError",
    });
  });

  it("refuses an answer with no id instead of saving movie/undefined (SAG-185)", async () => {
    const provider = setup();
    mswServer.use(
      http.get(`${tmdbBase}/movie/603`, () =>
        HttpResponse.json({ title: "The Matrix" }),
      ),
    );

    await expect(
      provider.getById("movie/603", { locale: "en" }),
    ).rejects.toMatchObject({ name: "ProviderError", kind: "invalid" });
  });

  it("refuses search results that are not a list", async () => {
    const provider = setup();
    mswServer.use(
      http.get(`${tmdbBase}/search/movie`, () =>
        HttpResponse.json({ results: "nope" }),
      ),
      http.get(`${tmdbBase}/search/tv`, () =>
        HttpResponse.json({ results: "nope" }),
      ),
    );

    await expect(
      provider.search("matrix", { locale: "en" }),
    ).rejects.toMatchObject({ name: "ProviderError" });
  });
});
