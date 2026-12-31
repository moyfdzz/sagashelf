import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderError } from "../providers/http";
import { importTimeLimitMs, processImportBatch } from "./process-imports";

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

const row = (n: number, person = 1) => ({
  id: `row-${n}`,
  jobId: `job-${person}`,
  userId: `user-${person}`,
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
  it("gives back the unit of a title the provider did not answer, even when the group fails later", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2), row(3)]);
    mocks.claimTitleFetch
      .mockResolvedValueOnce("ok")
      .mockRejectedValueOnce(new Error("database blip"));
    mocks.importMedia.mockRejectedValueOnce(
      new ProviderError("tmdb", "http", 503),
    );

    const summary = await run();

    // Titles go one at a time (SAG-331): the second was never asked for, so it took no unit.
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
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
      { locale: "es", signal: expect.any(AbortSignal) },
    );
    expect(mocks.importMedia).toHaveBeenCalledWith(
      expect.anything(),
      "tmdb",
      "tv/42",
      "es",
      expect.any(AbortSignal),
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

    // One unit for each lookup, and none for the save of the title they both found.
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(2);
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    expect(outcome.done).toEqual(["row-1"]);
    expect(outcome.skipped).toEqual([{ id: "row-2", reason: "duplicate" }]);
  });

  it("takes one unit of the day for the lookup and none for the save of what it found (SAG-368)", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    const order: string[] = [];
    mocks.claimTitleFetch.mockImplementation(async () => {
      order.push("unit");
      return "ok";
    });
    const matchByName = vi.fn(async () => {
      order.push("lookup");
      return "tv/42";
    });

    await runWith(matchByName);

    // The unit is taken before the provider is asked, and the save takes no other.
    expect(order).toEqual(["unit", "lookup"]);
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
  });

  it("gives the unit of a found name back, once, when its save gets no answer: the next run pays for it again", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockRejectedValue(new ProviderError("tmdb", "http", 503));

    await runWith(vi.fn().mockResolvedValue("tv/42"));

    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
    expect(mocks.finishImportRows.mock.calls[0]?.[1].retry).toEqual(["row-1"]);
  });

  it("gives back the units of every name found when the provider stops before their saves (SAG-368 review)", async () => {
    mocks.claimImportRows.mockResolvedValue([
      matchRow(1),
      matchRow(2),
      matchRow(3),
    ]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockRejectedValue(
      new ProviderError("tmdb", "circuit_open"),
    );
    const matchByName = vi
      .fn()
      .mockResolvedValueOnce("tv/1")
      .mockResolvedValueOnce("tv/2")
      .mockResolvedValueOnce("tv/3");

    await runWith(matchByName);

    // Written by hand: three lookups took three units; the first save stopped the provider and
    // the other two were never asked for. All three go back to the queue, so all three units do.
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(3);
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    expect(mocks.finishImportRows.mock.calls[0]?.[1].released).toEqual([
      "row-1",
      "row-2",
      "row-3",
    ]);
    expect(mocks.refundTitleFetches).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 3);
  });

  it("gives back the units of the names found when the group fails before their saves (SAG-368 review)", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.lookupTitles.mockRejectedValue(new Error("database blip"));
    const matchByName = vi
      .fn()
      .mockResolvedValueOnce("tv/1")
      .mockResolvedValueOnce("tv/2");

    await runWith(matchByName);

    expect(mocks.importMedia).not.toHaveBeenCalled();
    expect(mocks.finishImportRows.mock.calls[0]?.[1].retry).toEqual([
      "row-1",
      "row-2",
    ]);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 2);
  });

  it("gives back only the unit of the name still to save when the group fails, not the one of its duplicate", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.lookupTitles.mockRejectedValue(new Error("database blip"));

    // Both names are the same series: the second is listed as repeated before the failure.
    await runWith(vi.fn().mockResolvedValue("tv/42"));

    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    expect(outcome.skipped).toEqual([{ id: "row-2", reason: "duplicate" }]);
    expect(outcome.retry).toEqual(["row-1"]);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
  });

  it("keeps the unit of a name whose title we turn out to hold: the lookup was answered and the row is done", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:tv/42", { mediaId: "m1", hasEntry: false }]]),
    );
    mocks.writeEntries.mockResolvedValue({ added: 1, replaced: 0 });

    await runWith(vi.fn().mockResolvedValue("tv/42"));

    expect(mocks.importMedia).not.toHaveBeenCalled();
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
    expect(mocks.finishImportRows.mock.calls[0]?.[1].done).toEqual(["row-1"]);
  });

  it("asks nobody once the day of the person is over, and holds the names until tomorrow (SAG-368)", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    mocks.claimTitleFetch.mockResolvedValue("limit");
    const matchByName = vi.fn().mockResolvedValue("tv/42");

    const summary = await runWith(matchByName);

    expect(matchByName).not.toHaveBeenCalled();
    // Asked once: the second row knows the day is over.
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(1);
    const outcome = mocks.finishImportRows.mock.calls[0]?.[1];
    // Held, not a try and not given back: they wait for the next day.
    expect(outcome).toMatchObject({
      done: [],
      skipped: [],
      retry: [],
      released: [],
    });
    expect(mocks.pauseUntilTomorrow).toHaveBeenCalledWith({}, ["user-1"]);
    expect(summary.dayOver).toBe(1);
  });

  it("is listed as having no catalog id when no series fits, with its unit spent: the provider answered", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");

    await runWith(vi.fn().mockResolvedValue(null));

    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
    expect(mocks.importMedia).not.toHaveBeenCalled();
    expect(mocks.finishImportRows.mock.calls[0]?.[1].skipped).toEqual([
      { id: "row-1", reason: "no_source" },
    ]);
  });

  it("counts a try when TMDB does not answer, gives the unit back, and the others of the run still go on", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");

    const summary = await runWith(vi.fn().mockRejectedValue(new Error("down")));

    expect(mocks.finishImportRows.mock.calls[0]?.[1].retry).toEqual(["row-1"]);
    expect(summary.retried).toBe(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
  });

  it("is listed as not found at once when TMDB refuses the lookup, with no try", async () => {
    mocks.claimImportRows.mockResolvedValue([matchRow(1), matchRow(2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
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
    // The refusal was an answer, so its unit stays spent; the one of the 401 goes back.
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(2);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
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
    const options = { locale: "es", signal: expect.any(AbortSignal) };
    expect(openLibrary).toHaveBeenCalledWith(book, options);
    expect(mangadex).toHaveBeenCalledWith(manga, options);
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

describe("the size and the pace of a run (SAG-331)", () => {
  const outcomes = () =>
    mocks.finishImportRows.mock.calls.map((call) => call[1]);
  const all = (field: "done" | "retry" | "released") =>
    outcomes().flatMap((outcome) => outcome[field] ?? []);
  const book = (n: number) => ({
    ...row(n),
    entry: {
      ...row(n).entry,
      source: { provider: "open_library", id: `OL${n}W` },
    },
  });
  const sleep = vi.fn(async () => undefined);
  const both = () =>
    processImportBatch(
      {
        db: {} as never,
        providers: [{ id: "tmdb" }, { id: "open_library" }] as never,
      },
      { sleep },
    );

  it("asks for one title at a time, so the pace of each client holds", async () => {
    mocks.claimImportRows.mockResolvedValue(
      Array.from({ length: 60 }, (_, n) => row(n + 1, (n % 2) + 1)),
    );
    mocks.claimTitleFetch.mockResolvedValue("ok");
    let inFlight = 0;
    let most = 0;
    mocks.importMedia.mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return null;
    });

    await run();

    expect(mocks.importMedia).toHaveBeenCalledTimes(60);
    expect(most).toBe(1);
  });

  it("writes what a group of 25 did before the next one starts, a person at a time", async () => {
    mocks.claimImportRows.mockResolvedValue([
      ...Array.from({ length: 30 }, (_, n) => row(n + 1, 1)),
      ...Array.from({ length: 3 }, (_, n) => row(n + 101, 2)),
    ]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue(null);

    const summary = await run();

    // Written by hand: 25 of the first person, the 3 of the second, then the last 5 of the first.
    expect(outcomes().map((outcome) => outcome.skipped.length)).toEqual([
      25, 3, 5,
    ]);
    expect(summary.skipped).toBe(33);
  });

  it.each([
    ["circuit_open", 1],
    ["rate_limited", 3],
  ] as const)(
    "counts no try and spends no unit for a call that was never sent (%s), and leaves the rest of that provider for the next run",
    async (kind, asked) => {
      mocks.claimImportRows.mockResolvedValue([
        row(1),
        row(2),
        book(3),
        row(4),
      ]);
      mocks.claimTitleFetch.mockResolvedValue("ok");
      mocks.importMedia.mockImplementation(async (_deps, provider: string) => {
        if (provider === "tmdb") throw new ProviderError("tmdb", kind);
        return null;
      });

      const summary = await both();

      // The first title of TMDB stopped it (an open circuit at once, the pace after 3 asks two
      // seconds apart); the second and the fourth were not even asked for.
      expect(
        mocks.importMedia.mock.calls.map((call) => [call[1], call[2]]),
      ).toEqual([
        ...Array.from({ length: asked }, () => ["tmdb", "movie/1"]),
        ["open_library", "OL3W"],
      ]);
      expect(sleep.mock.calls).toEqual(
        Array.from({ length: asked - 1 }, () => [2_000]),
      );
      expect(all("released")).toEqual(["row-1", "row-2", "row-4"]);
      expect(all("retry")).toEqual([]);
      // Two units were taken (the first movie and the book) and the movie's went back.
      expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(2);
      expect(mocks.refundTitleFetches).toHaveBeenCalledTimes(1);
      expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
      expect(summary).toMatchObject({ released: 3, retried: 0, skipped: 1 });
    },
  );

  it("waits and asks again when the pace had no place for one call, and the import goes on", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia
      .mockRejectedValueOnce(new ProviderError("tmdb", "rate_limited"))
      .mockResolvedValue(null);
    sleep.mockClear();

    const summary = await both();

    expect(mocks.importMedia).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(all("released")).toEqual([]);
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ released: 0, skipped: 2 });
  });

  it("counts no try on the titles held because the day is over, when the group then fails", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2), row(3)]);
    mocks.claimTitleFetch
      .mockResolvedValueOnce("ok")
      .mockResolvedValue("limit");
    mocks.importMedia.mockResolvedValue({ id: "m1" });
    mocks.lookupTitles
      .mockResolvedValueOnce(new Map())
      .mockRejectedValueOnce(new Error("database blip"));

    await run();

    // Only the title that was asked for counts a try; the two the budget held wait for tomorrow.
    expect(all("retry")).toEqual(["row-1"]);
    expect(mocks.pauseUntilTomorrow).toHaveBeenCalledWith({}, ["user-1"]);
  });

  it("writes each entry on its own when the write of a group fails, so one bad entry is one try", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1), row(2), row(3)]);
    mocks.lookupTitles.mockResolvedValue(
      new Map(
        [1, 2, 3].map((n) => [
          `tmdb:movie/${n}`,
          { mediaId: `m${n}`, hasEntry: false },
        ]),
      ),
    );
    mocks.writeEntries
      .mockRejectedValueOnce(new Error("check constraint"))
      .mockResolvedValueOnce({ added: 1, replaced: 0 })
      .mockRejectedValueOnce(new Error("check constraint"))
      .mockResolvedValueOnce({ added: 1, replaced: 0 });

    const summary = await run();

    // The whole group, then one call for each of its 3 entries.
    expect(mocks.writeEntries.mock.calls.map((call) => call[2].length)).toEqual(
      [3, 1, 1, 1],
    );
    expect(all("done")).toEqual(["row-1", "row-3"]);
    expect(all("retry")).toEqual(["row-2"]);
    expect(outcomes()[0].counts).toEqual([
      { jobId: "job-1", added: 2, replaced: 0, kept: 0 },
    ]);
    expect(summary).toMatchObject({ added: 2, kept: 0, retried: 1 });
  });

  it("releases a title to look up by name when its provider did not send the call", async () => {
    const named = {
      ...row(1),
      entry: {
        ...row(1).entry,
        source: undefined,
        match: { kind: "tv", title: "Name", year: 2015 },
      },
    };
    mocks.claimImportRows.mockResolvedValue([named]);
    mocks.claimTitleFetch.mockResolvedValue("ok");

    await processImportBatch(
      {
        db: {} as never,
        providers: [
          {
            id: "tmdb",
            matchByName: vi
              .fn()
              .mockRejectedValue(new ProviderError("tmdb", "rate_limited")),
          },
        ] as never,
      },
      { sleep },
    );

    expect(all("released")).toEqual(["row-1"]);
    expect(all("retry")).toEqual([]);
    // The call was never sent, so the unit it took goes back (SAG-368).
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(1);
    expect(mocks.refundTitleFetches).toHaveBeenCalledWith({}, "user-1", 1);
  });

  it("gives the titles it has no time for back with no try and no unit taken", async () => {
    mocks.claimImportRows.mockResolvedValue(
      Array.from({ length: 30 }, (_, n) => row(n + 1)),
    );
    mocks.claimTitleFetch.mockResolvedValue("ok");
    let clock = 0;
    // Each title takes a minute: the eighth starts with less than its worst case left.
    mocks.importMedia.mockImplementation(async () => {
      clock += 60_000;
      return null;
    });

    const summary = await processImportBatch(
      { db: {} as never, providers: [{ id: "tmdb" }] as never },
      { now: () => clock },
    );

    // Written by hand: 8 minutes, a title a minute, and a title starts only with 48 s left.
    expect(importTimeLimitMs).toBe(8 * 60_000);
    expect(mocks.importMedia).toHaveBeenCalledTimes(8);
    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(8);
    expect(mocks.refundTitleFetches).not.toHaveBeenCalled();
    // The rest of the first group, then the group that never started.
    expect(all("released")).toEqual(
      Array.from({ length: 22 }, (_, n) => `row-${n + 9}`),
    );
    expect(all("retry")).toEqual([]);
    // The group that never started asked the database nothing: one statement gives it back.
    expect(mocks.lookupTitles).toHaveBeenCalledTimes(1);
    expect(mocks.finishImportRows).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ taken: 30, released: 22, skipped: 8 });
  });

  it("does not write a result twice when writing it fails, and the next person still goes on", async () => {
    mocks.claimImportRows.mockResolvedValue([row(1, 1), row(2, 2)]);
    mocks.claimTitleFetch.mockResolvedValue("ok");
    mocks.importMedia.mockResolvedValue(null);
    mocks.finishImportRows.mockRejectedValueOnce(new Error("database blip"));

    await expect(run()).resolves.toMatchObject({ taken: 2 });

    // One call for each person: the failed one is not repeated, since it may have been applied.
    expect(mocks.finishImportRows).toHaveBeenCalledTimes(2);
    expect(outcomes()[1].skipped).toEqual([
      { id: "row-2", reason: "not_found" },
    ]);
  });

  it("asks nothing more for a person whose day is over, in any of their groups", async () => {
    mocks.claimImportRows.mockResolvedValue(
      Array.from({ length: 30 }, (_, n) => row(n + 1)),
    );
    mocks.claimTitleFetch
      .mockResolvedValueOnce("ok")
      .mockResolvedValue("limit");
    mocks.importMedia.mockResolvedValue(null);

    const summary = await run();

    expect(mocks.claimTitleFetch).toHaveBeenCalledTimes(2);
    expect(mocks.importMedia).toHaveBeenCalledTimes(1);
    expect(mocks.pauseUntilTomorrow).toHaveBeenCalledWith({}, ["user-1"]);
    // The rows that wait for tomorrow are neither a try nor given back: the pause holds them.
    expect(all("retry")).toEqual([]);
    expect(all("released")).toEqual([]);
    expect(summary.dayOver).toBe(1);
  });
});
