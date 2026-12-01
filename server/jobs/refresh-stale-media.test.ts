import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { refreshBatchSize, refreshStaleMedia } from "./refresh-stale-media";
import { createTmdbProviderWithToken } from "../providers/tmdb";
import type { MediaProvider } from "../providers/types";
import { mswServer } from "../testing/msw";
import { tmdbBase, tmdbHandlers, type SeenRequest } from "../testing/tmdb";

const mocks = vi.hoisted(() => ({
  findMediaToRefresh: vi.fn(),
  markRefreshAttempt: vi.fn(),
  removeProviderData: vi.fn(),
  saveMedia: vi.fn(),
  saveParts: vi.fn(),
}));

vi.mock("../db/media-store", () => mocks);

const db = { execute: vi.fn() };
// No pauses between retries, so the failing provider answers quickly.
const provider = () =>
  createTmdbProviderWithToken("demo-token", {
    sleep: async () => undefined,
    retries: 0,
  });

const row = (
  externalId: string,
  mediaId = `media-${externalId}`,
  stale = false,
  expired = false,
) => ({
  mediaId,
  provider: "tmdb",
  externalId,
  stale,
  expired,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.saveMedia.mockImplementation(async () => "saved-id");
  mocks.markRefreshAttempt.mockResolvedValue(undefined);
  mocks.removeProviderData.mockResolvedValue(undefined);
  mocks.saveParts.mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("refreshStaleMedia", () => {
  it("asks for each title in both languages and saves them, with the seasons of a series", async () => {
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
    // English first, so the title column ends in Spanish.
    expect(
      mocks.saveMedia.mock.calls.map(([, media, locale]) => [
        media.externalId.id,
        locale,
      ]),
    ).toEqual([
      ["movie/603", "en"],
      ["movie/603", "es"],
      ["tv/1429", "en"],
      ["tv/1429", "es"],
    ]);
    const languages = seen
      .filter((request) => request.url.pathname.endsWith("/movie/603"))
      .map((request) => request.url.searchParams.get("language"));
    expect(languages.sort()).toEqual(["en-US", "es-MX"]);
    // A movie has no seasons (`saveParts` writes nothing for an empty list); the series does.
    expect(
      mocks.saveParts.mock.calls.map(([, id, parts]) => [id, parts.length > 0]),
    ).toEqual([
      ["saved-id", false],
      ["saved-id", true],
    ]);
  });

  it("marks a title fresh only with the last language it saves (SAG-182)", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.findMediaToRefresh.mockResolvedValue([row("movie/603")]);

    await refreshStaleMedia({ db, providers: [provider()] });

    expect(mocks.saveMedia.mock.calls.map((call) => call[3])).toEqual([
      false,
      true,
    ]);
  });

  it("stops before a title that no longer fits in the subrequest budget (SAG-182)", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/603"),
      row("movie/604"),
      row("movie/605"),
    ]);

    // One title spends 1 (the list) + 2 provider calls + 2 saves = 5, and the next one needs 12 free.
    const summary = await refreshStaleMedia(
      { db, providers: [provider()] },
      refreshBatchSize,
      16,
    );

    expect(summary).toEqual({ found: 3, refreshed: 1, failed: 0 });
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('"event":"media.refresh_budget"'),
    );
  });

  it("counts the retries of a failing provider against the budget (SAG-182)", async () => {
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

    // Two languages x 3 tries = 6 calls + the list + the note = 8: the second title no longer fits.
    const summary = await refreshStaleMedia(
      { db, providers: [retrying] },
      refreshBatchSize,
      19,
    );

    expect(summary).toEqual({ found: 2, refreshed: 0, failed: 1 });
  });

  it("asks the store only for the providers that are on (SAG-179)", async () => {
    mocks.findMediaToRefresh.mockResolvedValue([]);

    await refreshStaleMedia({ db, providers: [provider()] }, 3);

    expect(mocks.findMediaToRefresh).toHaveBeenCalledWith(db, 3, ["tmdb"]);
  });

  it("does nothing, and asks for nothing, on an empty run", async () => {
    const seen: SeenRequest[] = [];
    mswServer.use(...tmdbHandlers(seen));
    mocks.findMediaToRefresh.mockResolvedValue([]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 0, refreshed: 0, failed: 0 });
    expect(seen).toEqual([]);
    expect(mocks.saveMedia).not.toHaveBeenCalled();
  });

  it("does not even read the database when there is no provider", async () => {
    const summary = await refreshStaleMedia({ db, providers: [] });

    expect(summary).toEqual({ found: 0, refreshed: 0, failed: 0 });
    expect(mocks.findMediaToRefresh).not.toHaveBeenCalled();
  });

  it("keeps going when the provider fails on one title, and notes the attempt", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/movie/500`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
      ...tmdbHandlers(),
    );
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/500", "broken"),
      row("movie/603", "fine"),
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 2, refreshed: 1, failed: 1 });
    expect(mocks.markRefreshAttempt).toHaveBeenCalledTimes(1);
    expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "broken");
    expect(
      mocks.saveMedia.mock.calls.every(
        ([, media]) => media.externalId.id === "movie/603",
      ),
    ).toBe(true);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('"event":"media.refresh_failed"'),
    );
  });

  it("saves nothing of a title the provider no longer knows, and tries it again later", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.findMediaToRefresh.mockResolvedValue([row("movie/999999", "gone")]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
    expect(mocks.saveMedia).not.toHaveBeenCalled();
    expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "gone");
    expect(mocks.removeProviderData).not.toHaveBeenCalled();
  });

  it("removes what TMDB sent for a title it no longer knows once it is past 150 days (SAG-180)", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/999999", "gone", true),
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
    expect(mocks.removeProviderData).toHaveBeenCalledWith(db, "gone");
    expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
    expect(mocks.saveMedia).not.toHaveBeenCalled();
  });

  describe("a title known in one language only (SAG-303)", () => {
    const knownIn = (language: string) =>
      http.get(`${tmdbBase}/movie/700`, ({ request }) =>
        new URL(request.url).searchParams.get("language") === language
          ? HttpResponse.json({ id: 700, title: "Seven Hundred" })
          : HttpResponse.json({ status_code: 34 }, { status: 404 }),
      );
    const saved = () =>
      mocks.saveMedia.mock.calls.map(([, media, locale, fresh, forget]) => [
        media.externalId.id,
        locale,
        fresh,
        forget,
      ]);

    it("saves the language TMDB knows, marks the title fresh and forgets the synopsis of the other", async () => {
      mswServer.use(knownIn("en-US"), ...tmdbHandlers());
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/700", "half", true, true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      expect(saved()).toEqual([["movie/700", "en", true, "es"]]);
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith(
        '{"event":"media.refresh_one_language","provider":"tmdb","missing":"es","reason":"missing"}',
      );
    });

    it("does the same when only Spanish answers, and in a title that is not stale", async () => {
      mswServer.use(knownIn("es-MX"), ...tmdbHandlers());
      mocks.findMediaToRefresh.mockResolvedValue([row("movie/700", "half")]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      expect(saved()).toEqual([["movie/700", "es", true, "en"]]);
    });

    it("saves the language another source knows and keeps the synopsis of the other", async () => {
      const media = { externalId: { provider: "tvmaze", id: "82" } };
      const tvmaze = {
        id: "tvmaze",
        capabilities: { types: ["series"], parts: false, trending: false },
        getById: async (_: string, { locale }: { locale: string }) =>
          locale === "en" ? media : null,
      } as unknown as MediaProvider;
      mocks.findMediaToRefresh.mockResolvedValue([
        { ...row("82", "maze", true, true), provider: "tvmaze" },
      ]);

      const summary = await refreshStaleMedia({ db, providers: [tvmaze] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      expect(saved()).toEqual([["82", "en", true, undefined]]);
    });
  });

  it("notes the attempt, and keeps the data, when the removal fails (SAG-180)", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.removeProviderData.mockRejectedValue(new Error("db down"));
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/999999", "gone", true),
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
    expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "gone");
  });

  describe("a write of the not-found branch that fails (SAG-304)", () => {
    const logged = () =>
      vi.mocked(console.log).mock.calls.map(([line]) => String(line));

    it("logs a failed removal as such, notes the try once and counts both writes", async () => {
      mswServer.use(...tmdbHandlers());
      mocks.removeProviderData.mockRejectedValue(new Error("db down"));
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/999999", "gone", true),
        row("movie/603"),
      ]);

      // 1 (the list) + 2 provider calls + the removal + the note = 5, and the next title needs 12.
      const summary = await refreshStaleMedia(
        { db, providers: [provider()] },
        refreshBatchSize,
        16,
      );

      expect(summary).toEqual({ found: 2, refreshed: 0, failed: 1 });
      expect(mocks.removeProviderData).toHaveBeenCalledTimes(1);
      expect(mocks.markRefreshAttempt).toHaveBeenCalledTimes(1);
      expect(logged()).toContainEqual(
        '{"event":"media.refresh_write_failed","provider":"tmdb","attempted":"remove","reason":"missing","noted":true,"error":"Error"}',
      );
      expect(logged().join("\n")).not.toMatch(
        /media\.refresh_(failed|removed)"/,
      );
    });

    it("does not try the note again when the removal and the note both fail", async () => {
      mswServer.use(...tmdbHandlers());
      mocks.removeProviderData.mockRejectedValue(new Error("db down"));
      mocks.markRefreshAttempt.mockRejectedValue(new Error("db down"));
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/999999", "gone", true),
        row("movie/603"),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 2, refreshed: 1, failed: 1 });
      expect(mocks.markRefreshAttempt).toHaveBeenCalledTimes(1);
      expect(logged()).toContainEqual(
        '{"event":"media.refresh_write_failed","provider":"tmdb","attempted":"remove","reason":"missing","noted":false,"error":"Error"}',
      );
    });

    it("notes a missing title once when the note fails, and counts that one write", async () => {
      mswServer.use(...tmdbHandlers());
      mocks.markRefreshAttempt.mockRejectedValue(new Error("db down"));
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/999999", "gone"),
        row("movie/603"),
      ]);

      // 1 (the list) + 2 provider calls + the note = 4, so the next title (12) still fits in 16.
      const summary = await refreshStaleMedia(
        { db, providers: [provider()] },
        refreshBatchSize,
        16,
      );

      expect(summary).toEqual({ found: 2, refreshed: 1, failed: 1 });
      expect(mocks.markRefreshAttempt).toHaveBeenCalledTimes(1);
      expect(logged()).toContainEqual(
        '{"event":"media.refresh_write_failed","provider":"tmdb","attempted":"note","reason":"missing","error":"Error"}',
      );
      expect(logged().join("\n")).not.toMatch(
        /media\.refresh_(failed|missing)"/,
      );
    });

    it("logs a refused title whose note fails with its status", async () => {
      mswServer.use(
        http.get(`${tmdbBase}/movie/422`, () =>
          HttpResponse.json({ status_code: 7 }, { status: 422 }),
        ),
        ...tmdbHandlers(),
      );
      mocks.markRefreshAttempt.mockRejectedValue(new Error("db down"));
      mocks.findMediaToRefresh.mockResolvedValue([row("movie/422", "refused")]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(mocks.markRefreshAttempt).toHaveBeenCalledTimes(1);
      expect(logged()).toContainEqual(
        '{"event":"media.refresh_write_failed","provider":"tmdb","attempted":"note","reason":"refused","error":"Error","status":422}',
      );
      expect(logged().join("\n")).not.toMatch(
        /media\.refresh_(failed|refused)"/,
      );
    });
  });

  it("removes nothing when TMDB fails with an error that is not a 404, even past 150 days (SAG-180)", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/movie/500`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
      ...tmdbHandlers(),
    );
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/500", "down", true),
    ]);

    await refreshStaleMedia({ db, providers: [provider()] });

    expect(mocks.removeProviderData).not.toHaveBeenCalled();
    expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "down");
  });

  describe("a request the provider refuses (SAG-302)", () => {
    const answering = (statusFor: (language: string | null) => number) =>
      http.get(`${tmdbBase}/movie/422`, ({ request }) => {
        const status = statusFor(
          new URL(request.url).searchParams.get("language"),
        );
        return status === 200
          ? HttpResponse.json({ id: 422, title: "Four Two Two" })
          : HttpResponse.json({ status_code: 7 }, { status });
      });

    it("removes what TMDB sent for a title it refuses in both languages once it is past 180 days", async () => {
      mswServer.use(
        answering(() => 422),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "refused", true, true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
      expect(mocks.removeProviderData).toHaveBeenCalledWith(db, "refused");
      expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
      expect(mocks.saveMedia).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '"event":"media.refresh_removed","provider":"tmdb","status":422',
        ),
      );
    });

    it("keeps the data of a refused title past 150 days but not 180, since our own request may be at fault", async () => {
      mswServer.use(
        answering(() => 422),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "refused", true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "refused");
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('"event":"media.refresh_refused"'),
      );
    });

    it("holds a title TMDB does not know in one language and refuses in the other to the 180 days of a refusal", async () => {
      mswServer.use(
        answering((language) => (language === "es-MX" ? 404 : 422)),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "both", true),
      ]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "both");
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '"event":"media.refresh_refused","provider":"tmdb","status":422',
        ),
      );
    });

    it("notes a refused title that is not stale as refused, and tries it again later", async () => {
      mswServer.use(
        answering(() => 400),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([row("movie/422", "refused")]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "refused");
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '"event":"media.refresh_refused","provider":"tmdb","status":400',
        ),
      );
      expect(console.log).not.toHaveBeenCalledWith(
        expect.stringContaining('"event":"media.refresh_failed"'),
      );
    });

    it("saves nothing of a title refused in one language only before the 180 days, since our own request may be at fault", async () => {
      mswServer.use(
        answering((language) => (language === "es-MX" ? 422 : 200)),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "half", true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 0, failed: 1 });
      expect(mocks.saveMedia).not.toHaveBeenCalled();
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "half");
      expect(console.log).toHaveBeenCalledWith(
        '{"event":"media.refresh_refused","provider":"tmdb","status":422}',
      );
    });

    it("saves the other language when TMDB refuses the title in one language only past 180 days (SAG-303)", async () => {
      mswServer.use(
        answering((language) => (language === "es-MX" ? 422 : 200)),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "half", true, true),
      ]);

      const summary = await refreshStaleMedia({ db, providers: [provider()] });

      expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
      expect(mocks.saveMedia.mock.calls.map((call) => call.slice(2))).toEqual([
        ["en", true, "es"],
      ]);
      expect(console.log).toHaveBeenCalledWith(
        '{"event":"media.refresh_one_language","provider":"tmdb","missing":"es","reason":"refused","status":422}',
      );
    });

    it.each([401, 403, 429])(
      "keeps a %i as a failed try, even past 150 days",
      async (status) => {
        mswServer.use(
          answering(() => status),
          ...tmdbHandlers(),
        );
        mocks.findMediaToRefresh.mockResolvedValue([
          row("movie/422", "key", true, true),
        ]);

        await refreshStaleMedia({ db, providers: [provider()] });

        expect(mocks.removeProviderData).not.toHaveBeenCalled();
        expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "key");
        expect(console.log).toHaveBeenCalledWith(
          expect.stringContaining('"event":"media.refresh_failed"'),
        );
      },
    );

    it("keeps the title as a failed try when one language is refused and the other fails", async () => {
      mswServer.use(
        answering((language) => (language === "es-MX" ? 422 : 500)),
        ...tmdbHandlers(),
      );
      mocks.findMediaToRefresh.mockResolvedValue([
        row("movie/422", "mixed", true, true),
      ]);

      await refreshStaleMedia({ db, providers: [provider()] });

      expect(mocks.removeProviderData).not.toHaveBeenCalled();
      expect(mocks.markRefreshAttempt).toHaveBeenCalledWith(db, "mixed");
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('"event":"media.refresh_failed"'),
      );
    });
  });

  it("still finishes the batch when noting the attempt fails too", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/movie/500`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
      ...tmdbHandlers(),
    );
    mocks.markRefreshAttempt.mockRejectedValue(new Error("db down"));
    mocks.findMediaToRefresh.mockResolvedValue([
      row("movie/500"),
      row("movie/603"),
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 2, refreshed: 1, failed: 1 });
  });

  it("keeps a title whose seasons could not be fetched", async () => {
    mswServer.use(
      http.get(`${tmdbBase}/tv/1429`, ({ request }) =>
        // Only the request of the seasons fails; the details ask for the translations (SAG-49).
        (
          new URL(request.url).searchParams.get("append_to_response") ?? ""
        ).includes("season/")
          ? HttpResponse.json({}, { status: 500 })
          : HttpResponse.json({
              id: 1429,
              name: "Ataque a los Titanes",
              original_name: "進撃の巨人",
              overview: "Sinopsis",
              first_air_date: "2013-04-07",
              origin_country: ["JP"],
              genre_ids: [16],
              seasons: [{ season_number: 1, name: "Temporada 1" }],
            }),
      ),
    );
    mocks.findMediaToRefresh.mockResolvedValue([row("tv/1429")]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 1, refreshed: 1, failed: 0 });
    expect(mocks.saveMedia).toHaveBeenCalledTimes(2);
    expect(mocks.markRefreshAttempt).not.toHaveBeenCalled();
  });

  it("skips a title whose source is not available in this deployment", async () => {
    mswServer.use(...tmdbHandlers());
    mocks.findMediaToRefresh.mockResolvedValue([
      { mediaId: "x", provider: "mangadex", externalId: "abc" },
    ]);

    const summary = await refreshStaleMedia({ db, providers: [provider()] });

    expect(summary).toEqual({ found: 1, refreshed: 0, failed: 0 });
    expect(mocks.saveMedia).not.toHaveBeenCalled();
  });
});
