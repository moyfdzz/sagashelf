import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  refreshBatchSize,
  refreshStaleMedia,
  refreshSubrequestBudget,
} from "./refresh-stale-media";
import {
  refreshRow as row,
  refreshTmdb as provider,
} from "./refresh-stale-media.fixtures";
import { countOutgoingCalls, ProviderError } from "../providers/http";
import { createTmdbProviderWithToken } from "../providers/tmdb";
import type { MediaProvider } from "../providers/types";
import { mswServer } from "../testing/msw";
import {
  attackDetails,
  tmdbBase,
  tmdbHandlers,
  type SeenRequest,
} from "../testing/tmdb";

// The refresh asks TMDB once for both languages (SAG-307). The rest of the job is tested in
// `refresh-stale-media.test.ts`.
const mocks = vi.hoisted(() => ({
  findMediaToRefresh: vi.fn(),
  markRefreshAttempt: vi.fn(),
  removeProviderData: vi.fn(),
  saveMedia: vi.fn(),
  saveParts: vi.fn(),
}));

vi.mock("../db/media-store", () => mocks);

const db = { execute: vi.fn() };

const saved = () =>
  mocks.saveMedia.mock.calls.map(([, media, locale, fresh, forget]) => [
    media.externalId.id,
    locale,
    fresh,
    forget,
  ]);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.saveMedia.mockImplementation(async () => "saved-id");
  mocks.markRefreshAttempt.mockResolvedValue(undefined);
  mocks.removeProviderData.mockResolvedValue(undefined);
  mocks.saveParts.mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("refreshStaleMedia with one TMDB request for both languages (SAG-307)", () => {
  it("asks TMDB once per title when its answer carries both languages, twice when it lacks one (SAG-307)", async () => {
    const seen: SeenRequest[] = [];
    mswServer.use(...tmdbHandlers(seen));
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/603"),
      row("tv/1429"),
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 2, refreshed: 2, failed: 0 });
    expect(mocks.findMediaToRefresh).toHaveBeenCalledWith(
      db,
      refreshBatchSize,
      ["tmdb"],
    );
    // The movie's answer in Spanish carries the English of its translations: one request, one
    // save. The series has no translations, so English is asked too, and saved first so the title
    // column ends in Spanish.
    expect(
      mocks.saveMedia.mock.calls.map(([, media, locale]) => [
        media.externalId.id,
        locale,
      ]),
    ).toEqual([
      ["movie/603", "es"],
      ["tv/1429", "en"],
      ["tv/1429", "es"],
    ]);
    expect(mocks.saveMedia.mock.calls[0]?.[1].synopsis.en).toBe(
      "A computer hacker learns the truth about his world.",
    );
    const languages = (path: string) =>
      seen
        .filter(
          (request) =>
            request.url.pathname.endsWith(path) &&
            request.url.searchParams.get("append_to_response") ===
              "translations",
        )
        .map((request) => request.url.searchParams.get("language"));
    expect(languages("/movie/603")).toEqual(["es-MX"]);
    expect(languages("/tv/1429")).toEqual(["es-MX", "en-US"]);
    // A movie has no seasons (`saveParts` writes nothing for an empty list); the series does.
    expect(
      mocks.saveParts.mock.calls.map(([, id, parts]) => [id, parts.length > 0]),
    ).toEqual([
      ["saved-id", false],
      ["saved-id", true],
    ]);
  });

  it("counts the retries of a failing provider against the budget, with no second language after them (SAG-182, SAG-307)", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/movie/500`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
      ...tmdbHandlers(),
    );
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/500", "broken"),
      row("movie/603"),
    ]);
    const retrying = createTmdbProviderWithToken("demo-token", {
      sleep: async () => undefined,
      retries: 2,
    });

    // Spanish x 3 tries = 3 calls + the list + the note = 5, and the second title needs 15: it
    // fits in 20, and would not if English were asked after the failure.
    const summary = await refreshStaleMedia(
      { db, providers: [retrying] },
      refreshBatchSize,
      20,
    );

    expect(summary).toEqual({ found: 2, refreshed: 1, failed: 1 });
    expect(mocks.saveMedia).toHaveBeenCalledTimes(1);
  });

  describe("the subrequest budget with one request per title (SAG-307)", () => {
    // A series whose answer carries both languages, as TMDB sends a title opened by its id.
    const seriesWithTranslations = http.get(
      `${tmdbBase}/tv/1430`,
      ({ request }) => {
        const append =
          new URL(request.url).searchParams.get("append_to_response") ?? "";
        return HttpResponse.json({
          ...attackDetails,
          id: 1430,
          ...(append === "translations"
            ? {
                translations: {
                  translations: [
                    {
                      iso_639_1: "en",
                      iso_3166_1: "US",
                      data: { name: "Attack on Titan", overview: "Titans." },
                    },
                  ],
                },
              }
            : {}),
        });
      },
    );
    // Every statement the job runs is one of these mocks.
    const statements = () =>
      Object.values(mocks).reduce(
        (sum, mock) => sum + mock.mock.calls.length,
        0,
      );

    // Four runs a day must carry at least the 300 titles one person may save a day (ADR-035,
    // SAG-332): a full batch of either kind fits in the budget.
    it.each([["movie/603"], ["tv/1430"]])(
      "asks about a full batch of %s, 300 or more a day, and spends at most the budget",
      async (externalId) => {
        const fitting = refreshBatchSize;
        expect(fitting * 4).toBeGreaterThanOrEqual(300);
        mswServer.use(seriesWithTranslations, ...tmdbHandlers());
        mocks.findMediaToRefresh.mockResolvedValue(
          Array.from({ length: refreshBatchSize }, (_, index) =>
            row(externalId, `media-${index}`),
          ),
        );
        const before = countOutgoingCalls();

        const summary = await refreshStaleMedia({
          db,
          providers: [provider()],
        });

        expect(summary.refreshed).toBe(fitting);
        expect(mocks.saveMedia).toHaveBeenCalledTimes(fitting);
        expect(
          countOutgoingCalls() - before + statements(),
        ).toBeLessThanOrEqual(refreshSubrequestBudget);
      },
    );
  });

  describe("a title that answers in one language only", () => {
    it("keeps the synopsis of the other language that came in the translations (SAG-307)", async () => {
      const languages: (string | null)[] = [];
      mswServer.use(
        http.get(`${tmdbBase}/movie/701`, ({ request }) => {
          const language = new URL(request.url).searchParams.get("language");
          languages.push(language);
          return language === "es-MX"
            ? // No name in English and no original title: English is asked too, and is not known.
              HttpResponse.json({
                id: 701,
                title: "Setecientos uno",
                translations: {
                  translations: [
                    {
                      iso_639_1: "en",
                      iso_3166_1: "US",
                      data: { title: "", overview: "Seven hundred one." },
                    },
                  ],
                },
              })
            : HttpResponse.json({ status_code: 34 }, { status: 404 });
        }),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/701", "half", true, true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      // With no name in English the title would stay "not asked" there, so English is asked.
      expect(languages).toEqual(["es-MX", "en-US"]);
      expect(saved()).toEqual([["movie/701", "es", true, undefined]]);
      expect(mocks.saveMedia.mock.calls[0]?.[1].synopsis).toEqual({
        es: undefined,
        en: "Seven hundred one.",
      });
    });

    it("saves that TMDB has no synopsis in the language asked, so the old one is emptied (SAG-308)", async () => {
      mswServer.use(
        http.get(`${tmdbBase}/movie/705`, () =>
          HttpResponse.json({
            id: 705,
            title: "Setecientos cinco",
            overview: "",
            translations: {
              translations: [
                {
                  iso_639_1: "en",
                  iso_3166_1: "US",
                  data: { title: "Seven Hundred Five", overview: "Five." },
                },
              ],
            },
          }),
        ),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/705", "stale", true),
      ]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(saved()).toEqual([["movie/705", "es", true, undefined]]);
      const media = mocks.saveMedia.mock.calls[0]?.[1];
      expect(media.synopsis).toEqual({ en: "Five." });
      expect(media.noSynopsisIn).toEqual(["es"]);
    });

    it("asks once when the translations name the other language and say it has no synopsis", async () => {
      const languages: (string | null)[] = [];
      mswServer.use(
        http.get(`${tmdbBase}/movie/703`, ({ request }) => {
          languages.push(new URL(request.url).searchParams.get("language"));
          return HttpResponse.json({
            id: 703,
            title: "Setecientos tres",
            translations: {
              translations: [
                {
                  iso_639_1: "en",
                  iso_3166_1: "US",
                  data: { title: "Seven Hundred Three", overview: "" },
                },
              ],
            },
          });
        }),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([row("movie/703", "full")]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(languages).toEqual(["es-MX"]);
      expect(saved()).toEqual([["movie/703", "es", true, undefined]]);
      expect(mocks.saveMedia.mock.calls[0]?.[1].noSynopsisIn).toEqual(["en"]);
    });

    it("keeps the Spanish synopsis an English answer brings when Spanish is refused past 180 days", async () => {
      mswServer.use(
        http.get(`${tmdbBase}/movie/702`, ({ request }) =>
          new URL(request.url).searchParams.get("language") === "es-MX"
            ? HttpResponse.json({ status_code: 7 }, { status: 422 })
            : HttpResponse.json({
                id: 702,
                title: "Seven Hundred Two",
                translations: {
                  translations: [
                    {
                      iso_639_1: "es",
                      iso_3166_1: "ES",
                      data: { title: "", overview: "Setecientos dos." },
                    },
                  ],
                },
              }),
        ),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/702", "half", true, true),
      ]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(saved()).toEqual([["movie/702", "en", true, undefined]]);
      expect(mocks.saveMedia.mock.calls[0]?.[1].synopsis.es).toBe(
        "Setecientos dos.",
      );
    });

    it("forgets an old synopsis that the translations only say is empty", async () => {
      // "None there" never replaces a text we hold, so only a real text keeps the old one.
      mswServer.use(
        http.get(`${tmdbBase}/movie/704`, ({ request }) =>
          new URL(request.url).searchParams.get("language") === "es-MX"
            ? HttpResponse.json({
                id: 704,
                title: "Setecientos cuatro",
                translations: {
                  translations: [
                    {
                      iso_639_1: "en",
                      iso_3166_1: "US",
                      data: { title: "", overview: "" },
                    },
                  ],
                },
              })
            : HttpResponse.json({ status_code: 34 }, { status: 404 }),
        ),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/704", "half", true, true),
      ]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(saved()).toEqual([["movie/704", "es", true, "en"]]);
    });
  });

  describe("a Spanish refusal that the English answer carries (SAG-309)", () => {
    // Spanish is refused; English answers with the Spanish of its translations, as given.
    const refusedInSpanish = (
      spanish: { title?: string; overview?: string },
      languages: (string | null)[] = [],
    ) =>
      http.get(`${tmdbBase}/movie/706`, ({ request }) => {
        const language = new URL(request.url).searchParams.get("language");
        languages.push(language);
        return language === "es-MX"
          ? HttpResponse.json({ status_code: 7 }, { status: 422 })
          : HttpResponse.json({
              id: 706,
              title: "Seven Hundred Six",
              overview: "Six.",
              translations: {
                translations: [
                  { iso_639_1: "es", iso_3166_1: "MX", data: spanish },
                ],
              },
            });
      });

    it("saves the title before the 180 days when the English answer carries the Spanish name and synopsis", async () => {
      const languages: (string | null)[] = [];
      mswServer.use(
        refusedInSpanish(
          { title: "Setecientos seis", overview: "Seis." },
          languages,
        ),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/706", "carried", true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      expect(languages).toEqual(["es-MX", "en-US"]);
      expect(saved()).toEqual([["movie/706", "en", true, undefined]]);
      const media = mocks.saveMedia.mock.calls[0]?.[1];
      expect(media.titles.es).toBe("Setecientos seis");
      expect(media.synopsis.es).toBe("Seis.");
      expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      // The refusal stays in the log line, so it can still be seen.
      expect(console.log).toHaveBeenCalledWith(
        '{"event":"media.refresh_one_language","provider":"tmdb","missing":"es","reason":"refused","status":422}',
      );
    });

    it("saves it when the translations say there is no Spanish synopsis, which empties the old one", async () => {
      mswServer.use(
        refusedInSpanish({ title: "Setecientos seis", overview: "" }),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([row("movie/706", "carried")]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(saved()).toEqual([["movie/706", "en", true, "es"]]);
      expect(mocks.saveMedia.mock.calls[0]?.[1].noSynopsisIn).toEqual(["es"]);
    });

    it.each([
      ["no Spanish name", { overview: "Seis." }],
      ["no Spanish synopsis", { title: "Setecientos seis" }],
    ])(
      "still holds the title to the 180 days when the English answer has %s",
      async (_, spanish) => {
        mswServer.use(refusedInSpanish(spanish), ...tmdbHandlers());
        mocks.findMediaToRefresh.mockResolvedValue([
          row("movie/706", "partial", true),
        ]);

        const summary = await refreshStaleMedia({
          db,
          providers: [provider()],
        });

        expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
        expect(mocks.saveMedia).not.toHaveBeenCalled();
        expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "partial");
        expect(console.log).toHaveBeenCalledWith(
          '{"event":"media.refresh_refused","provider":"tmdb","status":422}',
        );
      },
    );

    it("is TMDB's rule only: another source that carries the refused language still waits", async () => {
      // MangaDex's English answer also fills the Spanish name and synopsis.
      const media = {
        externalId: { provider: "mangadex", id: "m-1" },
        titles: { en: "One", es: "Uno" },
        synopsis: { en: "One.", es: "Uno." },
      };
      const mangadex = {
        id: "mangadex",
        capabilities: { types: ["manga"], parts: false, trending: false },
        getById: async (_: string, { locale }: { locale: string }) => {
          if (locale === "es") throw new ProviderError("mangadex", "http", 400);
          return media;
        },
      } as unknown as MediaProvider;
      mocks.findMediaToRefresh.mockResolvedValue([
        { ...row("m-1", "manga", true), provider: "mangadex" },
      ]);

      const summary = await refreshStaleMedia({ db, providers: [mangadex] });

      expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
      expect(mocks.saveMedia).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "manga");
    });
  });

  describe("a title TMDB does not know in Spanish (SAG-309)", () => {
    // TMDB's 404 by id does not depend on the language: an unknown id answered 404 in es-MX,
    // en-US and a made-up language, and a known one 200 in all three (asked 2026-12-01).
    // English would answer here, to prove it is not asked and nothing is saved from it.
    const unknown = (languages: (string | null)[]) =>
      http.get(`${tmdbBase}/movie/707`, ({ request }) => {
        const language = new URL(request.url).searchParams.get("language");
        languages.push(language);
        return language === "es-MX"
          ? HttpResponse.json({ status_code: 34 }, { status: 404 })
          : HttpResponse.json({ id: 707, title: "Seven Hundred Seven" });
      });

    it.each([
      [true, "removeProviderData", "media.refresh_removed"],
      [false, "markRefreshAttempt", "media.refresh_missing"],
    ] as const)(
      "is gone with one request, not two (stale: %s)",
      async (stale, write, event) => {
        const languages: (string | null)[] = [];
        mswServer.use(unknown(languages), ...tmdbHandlers());
        mocks.findMediaToRefresh.mockResolvedValue([
          row("movie/707", "deleted", stale),
        ]);

        const summary = await refreshStaleMedia({
          db,
          providers: [provider()],
        });

        expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
        expect(languages).toEqual(["es-MX"]);
        expect(mocks[write]).toHaveBeenCalledWith(db, "deleted");
        expect(mocks.saveMedia).not.toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledWith(
          `{"event":"${event}","provider":"tmdb"}`,
        );
      },
    );
  });
});
