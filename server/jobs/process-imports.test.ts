import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderError } from "../providers/http";
import { processImportBatch } from "./process-imports";

const mocks = vi.hoisted(() => ({
  claimImportRows: vi.fn(),
  finishImportRows: vi.fn(),
  pauseUntilTomorrow: vi.fn(),
  lookupTitles: vi.fn(),
  writeEntries: vi.fn(),
  claimTitleFetch: vi.fn(),
  refundTitleFetches: vi.fn(),
  importMedia: vi.fn(),
}));

vi.mock("../db/import-queue", () => ({
  claimImportRows: mocks.claimImportRows,
  finishImportRows: mocks.finishImportRows,
  pauseUntilTomorrow: mocks.pauseUntilTomorrow,
}));
vi.mock("../db/import", () => ({
  lookupTitles: mocks.lookupTitles,
  writeEntries: mocks.writeEntries,
}));
vi.mock("../db/title-budget", () => ({
  claimTitleFetch: mocks.claimTitleFetch,
  refundTitleFetches: mocks.refundTitleFetches,
}));
vi.mock("../media/import", () => ({ importMedia: mocks.importMedia }));

const row = (n: number) => ({
  id: `row-${n}`,
  jobId: "job-1",
  userId: "user-1",
  position: n,
  title: `Title ${n}`,
  entry: {
    title: `Title ${n}`,
    source: { provider: "tmdb", id: `movie/${n}` },
    status: "completed",
    progress: 0,
    score: null,
    startedAt: null,
    finishedAt: null,
    notes: null,
    viewings: [],
  },
  attempts: 0,
  replace: false,
  keepVisibility: false,
  locale: "es",
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  mocks.lookupTitles.mockResolvedValue(new Map());
  mocks.writeEntries.mockResolvedValue({ added: 0, replaced: 0 });
});

const run = () =>
  processImportBatch({
    db: {} as never,
    providers: [{ id: "tmdb" }] as never,
  });

describe("a failure in the run of a person (SAG-241 review)", () => {
  it("gives back the units taken for titles the provider was never asked for", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2), row(3)]);
    mocks.claimTitleFetch
      .mockResolvedValueOnce("ok")
      .mockResolvedValueOnce("ok")
      .mockRejectedValueOnce(new Error("database blip"));

    const summary = await run();

    expect(mocks.importMedia).not.toHaveBeenCalled();
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 2);
    // Every row of the person counts a try, and the run still finishes.
    expect(mocks.finishImportRows.mock.calls[0]?.[1].retry).toEqual([
      "row-1",
      "row-2",
      "row-3",
    ]);
    expect(summary.retried).toBe(3);
  });

  it("does not refund units for calls the provider did answer", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    mocks.lookupTitles
      .mockResolvedValueOnce(new Map())
      .mockRejectedValueOnce(new Error("database blip"));

    await run();

    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
  });
});

describe("an entry with a name and a year but no id (SAG-243)", () => {
  const matchRow = (n: number) => {
    return {
      ...row(n),
      // No source, as a row stored for a title with only a name and a year.
      entry: {
        ...row(n).entry,
        source: undefined,
        match: { kind: "tv", title: `Name ${n}`, year: 2015 },
      },
    };
  };
  const runWith = (matchByName: unknown) =>
    processImportBatch({
      db: {} as never,
      providers: [{ id: "tmdb", matchByName }] as never,
    });

  it("is looked up, and then saved like any title with the id found", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    // Not held yet at the first look, held once it was saved.
    mocks.lookupTitles
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(
        new Map([["tmdb:tv/42", { mediaId: "m1", hasEntry: false }]]),
      );
    mocks.writeEntries.mockResolvedValue({ added: 1, replaced: 0 });
    const matchByName = vi.fn().mockResolvedValue("tv/42");

    await runWith(matchByName);

    expect(matchByName).toHaveBeenCalledWith(
      // A queued row from before SAG-52 has no `anime`: it reads as true, as it meant then.
      { kind: "tv", title: "Name 1", year: 2015, anime: true },
      { locale: "es" },
    );
    expect(mocks.importMedia).toHaveBeenCalledWith(
      expect.anything(),
      "tmdb",
      "tv/42",
      "es",
    );
    expect(mocks.finishImportRows.mock.calls[0]?.[1].done).toEqual(["row-1"]);
  });

  it("saves a series once when two seasons of it were found, and lists the second as repeated", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    mocks.lookupTitles
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(
        new Map([["tmdb:tv/42", { mediaId: "m1", hasEntry: false }]]),
      );
    mocks.writeEntries.mockResolvedValue({ added: 1, replaced: 0 });

    await runWith(vi.fn().mockResolvedValue("tv/42"));

    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(1);
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    expect(outcome.done).toEqual(["row-1"]);
    expect(outcome.skipped).toEqual([{ id: "row-2", reason: "duplicate" }]);
  });

  it("is listed as having no catalog id when no series fits, and costs no budget", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);

    await runWith(vi.fn().mockResolvedValue(null));

    expect(mocks.claimTitleFetch).not.toHaveBeenCalled();
    expect(mocks.importMedia).not.toHaveBeenCalled();
    expect(mocks.finishImportRows.mock.calls[0]?.[1].skipped).toEqual([
      { id: "row-1", reason: "no_source" },
    ]);
  });

  it("counts a try when TMDB does not answer, and the others of the run still go on", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);

    const summary = await runWith(vi.fn().mockRejectedValue(new Error("down")));

    expect(mocks.finishImportRows.mock.calls[0]?.[1].retry).toEqual(["row-1"]);
    expect(summary.retried).toBe(1);
  });

  it("is listed as not found at once when TMDB refuses the lookup, with no try", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    const matchByName = vi
      .fn()
      .mockRejectedValueOnce(new ProviderError("tmdb", "http", 422))
      .mockRejectedValueOnce(new ProviderError("tmdb", "http", 401));

    const summary = await runWith(matchByName);

    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    expect(outcome.skipped).toEqual([{ id: "row-1", reason: "not_found" }]);
    // A 401 speaks of our key, not of the title: it stays a try.
    expect(outcome.retry).toEqual(["row-2"]);
    expect(summary.retried).toBe(1);
    expect(mocks.claimTitleFetch).not.toHaveBeenCalled();
  });

  it("is listed as having no catalog id when the provider cannot match", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);

    await runWith(undefined);

    expect(mocks.finishImportRows.mock.calls[0]?.[1].skipped).toEqual([
      { id: "row-1", reason: "no_source" },
    ]);
  });
});

describe("a book or a manga with a name but no id (SAG-297)", () => {
  const named = (n: number, match: Record<string, unknown>) => ({
    ...row(n),
    entry: { ...row(n).entry, source: undefined, match },
  });

  it("is looked up in the catalog of its kind, and saved with the id of that catalog", async () => {
    const book = { kind: "book", title: "Dune", author: "Herbert", year: null };
    const manga = { kind: "manga", title: "Berserk", year: 1989 };
    mocks.claimImportRows.mockResolvedValue([named(1, book), named(2, manga)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    const tmdb = vi.fn().mockResolvedValue("movie/1");
    const openLibrary = vi.fn().mockResolvedValue("OL893414W");
    const mangadex = vi
      .fn()
      .mockResolvedValue("801513ba-a712-498c-8f57-cae55b38cc92");

    await processImportBatch({
      db: {} as never,
      providers: [
        { id: "tmdb", matchByName: tmdb },
        { id: "open_library", matchByName: openLibrary },
        { id: "mangadex", matchByName: mangadex },
      ] as never,
    });

    expect(tmdb).not.toHaveBeenCalled();
    expect(openLibrary).toHaveBeenCalledWith(book, { locale: "es" });
    expect(mangadex).toHaveBeenCalledWith(manga, { locale: "es" });
    expect(
      mocks.importMedia.mock.calls.map((call) => call.slice(1, 3)),
    ).toEqual([
      ["open_library", "OL893414W"],
      ["mangadex", "801513ba-a712-498c-8f57-cae55b38cc92"],
    ]);
  });

  it("is listed as having no catalog id when the provider of its kind is not there", async () => {
    mocks.claimImportRows.mockResolvedValue([
      named(1, { kind: "manga", title: "Berserk", year: 1989 }),
    ]);
    const tmdb = vi.fn().mockResolvedValue("movie/1");

    await processImportBatch({
      db: {} as never,
      providers: [{ id: "tmdb", matchByName: tmdb }] as never,
    });

    expect(tmdb).not.toHaveBeenCalled();
    expect(mocks.finishImportRows.mock.calls[0]?.[1].skipped).toEqual([
      { id: "row-1", reason: "no_source" },
    ]);
  });
});

describe("a save the provider refuses (SAG-301)", () => {
  it("is listed as not found at once with its unit spent; a provider that does not answer is a try", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2), row(3)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia
      .mockRejectedValueOnce(new ProviderError("tmdb", "http", 400))
      .mockRejectedValueOnce(new ProviderError("tmdb", "http", 503))
      .mockRejectedValueOnce(new ProviderError("tmdb", "http", 429));

    const summary = await run();

    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    expect(outcome.skipped).toEqual([{ id: "row-1", reason: "not_found" }]);
    expect(outcome.retry).toEqual(["row-2", "row-3"]);
    expect(summary.retried).toBe(2);
    // The refused call was answered, like a 404, so only the two that were not answered go back.
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 2);
  });
});
