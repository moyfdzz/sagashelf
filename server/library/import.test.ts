import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseImportFile } from "./import-file";
import { previewImport, runImport } from "./import";

const mocks = vi.hoisted(() => ({
  lookupTitles: vi.fn(),
  // No title of a file is held under its name unless a test says so (SAG-52).
  matchTitlesByName: vi.fn<
    (db: unknown, wanted: unknown) => Promise<Map<string, unknown>>
  >(async () => new Map()),
  writeEntries: vi.fn(),
  enqueueImport: vi.fn(),
  hasRoomInQueue: vi.fn(),
  startImport: vi.fn(),
  cancelImport: vi.fn(),
  hasPinnedFavorites: vi.fn(),
}));

vi.mock("../db/import", () => ({
  lookupTitles: mocks.lookupTitles,
  matchTitlesByName: mocks.matchTitlesByName,
  writeEntries: mocks.writeEntries,
}));
vi.mock("../db/import-queue", () => ({
  enqueueImport: mocks.enqueueImport,
  hasRoomInQueue: mocks.hasRoomInQueue,
  startImport: mocks.startImport,
  cancelImport: mocks.cancelImport,
}));
vi.mock("../db/favorite-places", () => ({
  hasPinnedFavorites: mocks.hasPinnedFavorites,
}));

const entry = (n: number, provider = "tmdb") => ({
  title: `Title ${n}`,
  source: { provider, id: `movie/${n}` },
  status: "completed",
  progress: 0,
  score: null,
  startedAt: null,
  finishedAt: null,
  notes: null,
  viewings: [],
});

function fileOf(entries: unknown[]) {
  const parsed = parseImportFile(
    JSON.stringify({ schemaVersion: 1, libraryEntries: entries }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

const held = (mediaId: string) => ({
  mediaId,
  hasEntry: false,
  type: "movie",
  episodes: 0,
});

/** The result of an import that was taken: a refusal fails the test. */
function taken<T>(result: T | "queue_full" | "day_limit" | "busy"): T {
  if (typeof result === "string") throw new Error("The import was refused");
  return result;
}

const run = (entries: unknown[], replace = false) =>
  runImport(
    { db: {} as never, providers: [{ id: "tmdb" }] as never },
    "user-1",
    fileOf(entries),
    { replace, keepVisibility: true, locale: "en" },
  );

beforeEach(() => {
  // Nothing is held, so every entry of the file needs the provider.
  mocks.lookupTitles.mockReset().mockResolvedValue(new Map());
  mocks.writeEntries.mockReset().mockResolvedValue({ added: 0, replaced: 0 });
  mocks.enqueueImport.mockReset().mockResolvedValue("job-1");
  mocks.hasRoomInQueue.mockReset().mockResolvedValue(true);
  mocks.startImport.mockReset().mockResolvedValue({ hold: "hold-1" });
  mocks.cancelImport.mockReset().mockResolvedValue(undefined);
  mocks.hasPinnedFavorites.mockReset().mockResolvedValue(false);
  mocks.matchTitlesByName.mockReset().mockResolvedValue(new Map());
});

describe("the places of pinned favorites in a file (SAG-275, ADR-069)", () => {
  const pinned = (n: number, place: number) => ({
    ...entry(n),
    favoritedAt: "2026-11-20T18:30:00Z",
    favoriteRank: place,
  });

  it("keeps them, from 0, for a person who has pinned none", async () => {
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/1", held("m1")]]),
    );

    await run([pinned(1, 3), pinned(2, 1)]);

    expect(mocks.hasPinnedFavorites).toHaveBeenCalledWith({}, "user-1");
    expect(mocks.writeEntries.mock.calls[0]?.[2]?.[0]?.favoriteRank).toBe(2);
    // The queue keeps the place of the file, from 1, for when it writes the title.
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.pending[0]?.entry.favoriteRank).toBe(1);
  });

  it("drops them, written now or queued, for a person who has pinned some", async () => {
    mocks.hasPinnedFavorites.mockResolvedValue(true);
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/1", held("m1")]]),
    );

    await run([pinned(1, 3), pinned(2, 1)]);

    const written = mocks.writeEntries.mock.calls[0]?.[2]?.[0];
    expect(written?.favoriteRank).toBeNull();
    // Still a favorite, only not pinned.
    expect(written?.favoritedAt).toBe("2026-11-20T18:30:00.000Z");
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.pending[0]?.entry.favoriteRank).toBeNull();
  });
});

describe("what one person may have waiting (SAG-368)", () => {
  it("asks whether the new titles of the file fit, counting only the ones that would wait", async () => {
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/1", held("m1")]]),
    );

    await run([entry(1), entry(2), entry(3), entry(4, "elsewhere")]);

    // Written by hand: one is held, one is of a source we do not ask, two would wait.
    expect(mocks.hasRoomInQueue).toHaveBeenCalledWith({}, "user-1", 2);
  });

  it("refuses the whole file before writing anything when they do not fit", async () => {
    mocks.hasRoomInQueue.mockResolvedValue(false);
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/1", held("m1")]]),
    );

    expect(await run([entry(1), entry(2)])).toBe("queue_full");
    expect(mocks.writeEntries).not.toHaveBeenCalled();
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  it("says so too when the room was taken while the file was being written", async () => {
    mocks.enqueueImport.mockResolvedValue(null);

    expect(await run([entry(1)])).toBe("queue_full");
  });
});

describe("the imports of a day, one at a time (SAG-368)", () => {
  it("starts the import before it reads or writes anything of the person", async () => {
    await run([entry(1)]);

    expect(mocks.startImport).toHaveBeenCalledWith({}, "user-1");
    const started = mocks.startImport.mock.invocationCallOrder[0] ?? Infinity;
    for (const next of [
      mocks.hasPinnedFavorites,
      mocks.lookupTitles,
      mocks.hasRoomInQueue,
      mocks.writeEntries,
      mocks.enqueueImport,
    ]) {
      expect(next.mock.invocationCallOrder[0]).toBeGreaterThan(started);
    }
    // An import that was queued keeps its import of the day, and the statement that queues lets
    // the person go, by the hold of this import.
    expect(mocks.cancelImport).not.toHaveBeenCalled();
    expect(mocks.enqueueImport.mock.calls[0]?.[3]).toBe("hold-1");
  });

  it.each([
    ["limit", "day_limit"],
    ["busy", "busy"],
  ] as const)(
    "refuses the file whole when the start answers %s, and gives nothing back",
    async (start, refusal) => {
      mocks.startImport.mockResolvedValue(start);

      expect(await run([entry(1)])).toBe(refusal);
      expect(mocks.lookupTitles).not.toHaveBeenCalled();
      expect(mocks.writeEntries).not.toHaveBeenCalled();
      expect(mocks.enqueueImport).not.toHaveBeenCalled();
      // Nothing was taken, and the hold is the other import's.
      expect(mocks.cancelImport).not.toHaveBeenCalled();
    },
  );

  it("writes nothing for an account that is gone", async () => {
    mocks.startImport.mockResolvedValue("gone");

    await expect(run([entry(1)])).rejects.toThrow("gone");
    expect(mocks.writeEntries).not.toHaveBeenCalled();
    expect(mocks.cancelImport).not.toHaveBeenCalled();
  });

  it("gives the import of the day back when the file did not fit, asked before anything was written", async () => {
    mocks.hasRoomInQueue.mockResolvedValue(false);

    expect(await run([entry(1)])).toBe("queue_full");
    expect(mocks.cancelImport.mock.calls).toEqual([
      [{}, "user-1", "hold-1", true],
    ]);
  });

  it("still says the file did not fit when letting the person go fails, and asks once", async () => {
    mocks.hasRoomInQueue.mockResolvedValue(false);
    mocks.cancelImport.mockRejectedValue(new Error("no database"));

    expect(await run([entry(1)])).toBe("queue_full");
    expect(mocks.cancelImport).toHaveBeenCalledTimes(1);
  });

  it("keeps the import counted once the write was asked for: a file refused by the statement that queues, or a write that failed", async () => {
    mocks.enqueueImport.mockResolvedValue(null);
    expect(await run([entry(1)])).toBe("queue_full");
    expect(mocks.cancelImport.mock.calls).toEqual([
      [{}, "user-1", "hold-1", false],
    ]);

    mocks.cancelImport.mockClear();
    mocks.writeEntries.mockRejectedValue(new Error("the write failed"));
    await expect(run([entry(1)])).rejects.toThrow("the write failed");
    expect(mocks.cancelImport.mock.calls).toEqual([
      [{}, "user-1", "hold-1", false],
    ]);

    mocks.cancelImport.mockClear();
    mocks.writeEntries.mockResolvedValue({ added: 0, replaced: 0 });
    mocks.enqueueImport.mockRejectedValue(new Error("the queue failed"));
    await expect(run([entry(1)])).rejects.toThrow("the queue failed");
    expect(mocks.cancelImport.mock.calls).toEqual([
      [{}, "user-1", "hold-1", false],
    ]);
  });

  it("gives the import back when it failed before anything was written, and reports that failure even if letting go fails too", async () => {
    mocks.lookupTitles.mockRejectedValue(new Error("the read failed"));

    await expect(run([entry(1)])).rejects.toThrow("the read failed");
    expect(mocks.cancelImport.mock.calls).toEqual([
      [{}, "user-1", "hold-1", true],
    ]);

    mocks.cancelImport.mockRejectedValue(new Error("no database"));
    await expect(run([entry(1)])).rejects.toThrow("the read failed");
  });
});

describe("the upload of an import (SAG-241, ADR-047)", () => {
  it("queues every title only a provider knows, with no cap, and asks nobody", async () => {
    const result = await run(
      Array.from({ length: 40 }, (_, n) => entry(n + 1)),
    );

    expect(result).toMatchObject({ added: 0, queued: 40, skipped: [] });
    const [, userId, job] = mocks.enqueueImport.mock.calls[0] ?? [];
    expect(userId).toBe("user-1");
    expect(job.pending).toHaveLength(40);
    expect(job.total).toBe(40);
    expect(job.locale).toBe("en");
    expect(job.keepVisibility).toBe(true);
    // Each waiting title keeps its entry, so the queue can write it later.
    expect(job.pending[0]).toMatchObject({
      title: "Title 1",
      entry: { source: { provider: "tmdb", id: "movie/1" } },
    });
  });

  it("writes the titles we hold now and does not queue them", async () => {
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/1", held("m1")]]),
    );
    mocks.writeEntries.mockResolvedValue({ added: 1, replaced: 0 });

    const result = await run([entry(1), entry(2)]);

    expect(mocks.writeEntries).toHaveBeenCalledTimes(1);
    expect(mocks.writeEntries.mock.calls[0]?.[2]).toHaveLength(1);
    expect(result).toMatchObject({ added: 1, queued: 1 });
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.pending.map((row: { title: string }) => row.title)).toEqual([
      "Title 2",
    ]);
    expect(job.written).toEqual({ added: 1, replaced: 0, kept: 0 });
  });

  it("lists the titles left out, with the reason, in the job", async () => {
    const result = await run([
      entry(1),
      entry(2, "mangadex"),
      { title: "No id", status: "completed" },
    ]);

    expect(taken(result).skipped).toEqual([
      { title: "No id", reason: "no_source" },
      { title: "Title 2", reason: "unsupported_provider" },
    ]);
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.total).toBe(3);
    expect(job.skipped.map((row: { reason: string }) => row.reason)).toEqual([
      "no_source",
      "unsupported_provider",
    ]);
  });

  it("lists the second id of a title as a duplicate, and counts what already existed as kept", async () => {
    mocks.lookupTitles.mockResolvedValue(
      new Map([
        ["tmdb:movie/1", held("m1")],
        ["tmdb:movie/2", held("m1")],
      ]),
    );
    // One row is written but it was already there.
    mocks.writeEntries.mockResolvedValue({ added: 0, replaced: 0 });

    const result = await run([entry(1), entry(2)]);

    expect(mocks.writeEntries.mock.calls[0]?.[2]).toHaveLength(1);
    expect(result).toMatchObject({ kept: 1, queued: 0 });
    expect(taken(result).skipped).toEqual([
      { title: "Title 2", reason: "duplicate" },
    ]);
  });

  it("gives every row of the job its own place, so the list keeps an order", async () => {
    await run([entry(1), entry(2, "mangadex"), entry(3)]);

    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    const places = [...job.pending, ...job.skipped].map(
      (row: { position: number }) => row.position,
    );
    expect(new Set(places).size).toBe(places.length);
  });
});

describe("an entry with a name and a year but no id (SAG-243)", () => {
  // No source: the file text leaves out a key that is undefined.
  const wanted = (n: number) => ({
    ...entry(n),
    source: undefined,
    match: { kind: "tv", title: `Name ${n}`, year: 2015 },
  });

  it("waits in the queue with its name and year, counted in the total, and asks nobody", async () => {
    const result = await run([entry(1), wanted(2), wanted(3)]);

    expect(result).toMatchObject({ added: 0, queued: 3, skipped: [] });
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.total).toBe(3);
    expect(job.pending).toHaveLength(3);
    expect(job.pending[1].entry.match).toEqual({
      kind: "tv",
      title: "Name 2",
      year: 2015,
      anime: true,
    });
    expect(job.pending[1].entry.source).toBeUndefined();
  });

  it("prefers the id of the entry when it has both", async () => {
    const result = await run([{ ...entry(1), match: wanted(1).match }]);

    expect(taken(result).queued).toBe(1);
    expect(
      mocks.enqueueImport.mock.calls[0]?.[2].pending[0].entry.source,
    ).toEqual({ provider: "tmdb", id: "movie/1" });
  });
});

describe("a title of a CSV that we hold under its name (SAG-52, ADR-072)", () => {
  const csv = (lines: string[]) => {
    const parsed = parseImportFile(
      ["title,type,year,provider,external_id", ...lines].join("\n"),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  };
  const deps = { db: {} as never, providers: [{ id: "tmdb" }] as never };

  it("is written now with the id of the title found, and never queued", async () => {
    mocks.matchTitlesByName.mockResolvedValue(
      new Map([
        [
          "match:movie:any:2010:inception",
          { provider: "tmdb", id: "movie/27205" },
        ],
      ]),
    );
    mocks.lookupTitles.mockImplementation(
      async (_db, _user, sources) =>
        new Map(
          sources
            .filter((source: { id: string }) => source.id === "movie/27205")
            .map(() => ["tmdb:movie/27205", held("m-1")]),
        ),
    );
    mocks.writeEntries.mockResolvedValue({ added: 1, replaced: 0 });

    const result = await runImport(
      deps,
      "user-1",
      csv(["Inception,movie,2010,,", "Dark,series,2017,,"]),
      {
        replace: false,
        locale: "es",
      },
    );

    expect(mocks.matchTitlesByName.mock.calls[0]?.[1]).toEqual([
      {
        key: "match:movie:any:2010:inception",
        kind: "movie",
        title: "Inception",
        year: 2010,
        anime: false,
      },
      {
        key: "match:tv:any:2017:dark",
        kind: "tv",
        title: "Dark",
        year: 2017,
        anime: false,
      },
    ]);
    expect(mocks.writeEntries.mock.calls[0]?.[2]).toEqual([
      expect.objectContaining({
        mediaId: "m-1",
        status: "planned",
        visibility: "private",
      }),
    ]);
    expect(result).toMatchObject({ added: 1, queued: 1, skipped: [] });
    const job = mocks.enqueueImport.mock.calls[0]?.[2];
    expect(job.pending.map((row: { title: string }) => row.title)).toEqual([
      "Dark (2017)",
    ]);
    // Every row of the file is counted once.
    expect(job.total).toBe(2);
  });

  it("lists it as a duplicate when the file also names that title by its id", async () => {
    mocks.matchTitlesByName.mockResolvedValue(
      new Map([
        [
          "match:movie:any:2010:inception",
          { provider: "tmdb", id: "movie/27205" },
        ],
      ]),
    );
    const result = await runImport(
      deps,
      "user-1",
      csv([",,,tmdb,movie/27205", "Inception,movie,2010,,"]),
      { replace: false, locale: "es" },
    );
    expect(taken(result).skipped).toEqual([
      { title: "Inception (2010)", reason: "duplicate" },
    ]);
  });

  it("is counted in the preview as a title we hold, not one to look for", async () => {
    mocks.matchTitlesByName.mockResolvedValue(
      new Map([
        [
          "match:movie:any:2010:inception",
          { provider: "tmdb", id: "movie/27205" },
        ],
      ]),
    );
    mocks.lookupTitles.mockResolvedValue(
      new Map([["tmdb:movie/27205", held("m-1")]]),
    );

    const preview = await previewImport(
      deps,
      "user-1",
      csv(["Inception,movie,2010,,", "Dark,series,2017,,"]),
    );

    expect(preview).toMatchObject({ add: 1, fetch: 0, match: 1 });
  });
});
