import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderError } from "../providers/http";
import { mangaupdatesCallMs } from "../providers/mangaupdates";
import {
  refreshVolumeCounts,
  seriesPerRun,
  seriesTimeoutMs,
  volumesTimeLimitMs,
} from "./refresh-volume-counts";

const mocks = vi.hoisted(() => ({
  findSeriesToCheck: vi.fn(),
  saveVolumeCounts: vi.fn(),
}));

vi.mock("../db/volume-counts", () => ({
  followedRecheckDays: 7,
  findSeriesToCheck: mocks.findSeriesToCheck,
  saveVolumeCounts: mocks.saveVolumeCounts,
}));

const db = { execute: vi.fn() };
const now = () => new Date("2026-12-07T12:00:00Z");
const day = 24 * 60 * 60 * 1000;

const series = (id: number, followed = false) => ({
  mediaId: `media-${id}`,
  seriesId: id,
  followed,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe("refreshVolumeCounts (SAG-327)", () => {
  it("asks about each series that is due and saves every answer in one statement", async () => {
    mocks.findSeriesToCheck.mockResolvedValue([
      series(1),
      series(2),
      series(3),
    ]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockResolvedValueOnce({ volumeCount: 43, final: false })
        .mockResolvedValueOnce({ volumeCount: null, final: false })
        .mockResolvedValueOnce(null),
    };

    const summary = await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(summary).toEqual({
      found: 3,
      counted: 1,
      noCount: 2,
      failed: 0,
      stopped: false,
    });
    expect(mocks.findSeriesToCheck).toHaveBeenCalledWith(db, 8);
    expect(mangaupdates.getSeries.mock.calls.map((call) => call[0])).toEqual([
      1, 2, 3,
    ]);
    expect(mocks.saveVolumeCounts).toHaveBeenCalledTimes(1);
    const inAMonth = new Date(now().getTime() + 30 * day);
    expect(mocks.saveVolumeCounts.mock.calls[0]?.[1]).toEqual([
      {
        ...series(1),
        answered: true,
        volumeCount: 43,
        final: false,
        nextCheckAt: inAMonth,
      },
      // A webtoon has no volumes, and a series MangaUpdates lost has none either.
      {
        ...series(2),
        answered: true,
        volumeCount: null,
        final: false,
        nextCheckAt: inAMonth,
      },
      {
        ...series(3),
        answered: true,
        volumeCount: null,
        final: false,
        nextCheckAt: inAMonth,
      },
    ]);
  });

  it("keeps what it knew of a series that failed, and tries it again in a day", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    mocks.findSeriesToCheck.mockResolvedValue([series(1), series(2)]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockRejectedValueOnce(new ProviderError("mangaupdates", "timeout"))
        .mockResolvedValueOnce({ volumeCount: 24, final: true }),
    };

    const summary = await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(summary).toMatchObject({ counted: 1, failed: 1, stopped: false });
    expect(mocks.saveVolumeCounts.mock.calls[0]?.[1]).toEqual([
      {
        ...series(1),
        answered: false,
        volumeCount: null,
        final: false,
        nextCheckAt: new Date(now().getTime() + day),
      },
      {
        ...series(2),
        answered: true,
        volumeCount: 24,
        final: true,
        nextCheckAt: new Date(now().getTime() + 30 * day),
      },
    ]);
  });

  it("logs why a series failed, and nothing for one that answered or that stopped the run (SAG-348)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    mocks.findSeriesToCheck.mockResolvedValue([
      series(1),
      series(2),
      series(3),
    ]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockRejectedValueOnce(new ProviderError("mangaupdates", "http", 403))
        .mockResolvedValueOnce({ volumeCount: 24, final: true })
        .mockRejectedValueOnce(new ProviderError("mangaupdates", "http", 429)),
    };

    const summary = await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(summary).toMatchObject({ failed: 1, counted: 1, stopped: true });
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "volumes.failed",
          id: 1,
          reason: "http_4xx",
          status: 403,
        }),
      ],
    ]);
  });

  it("asks again in a week about a series somebody reads with its alerts on, and in a day when it failed (SAG-103)", async () => {
    mocks.findSeriesToCheck.mockResolvedValue([
      series(1, true),
      series(2, true),
      series(3, true),
    ]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockResolvedValueOnce({ volumeCount: 24, final: false })
        .mockRejectedValueOnce(new ProviderError("mangaupdates", "timeout"))
        // A webtoon gives no count, so no alert: it waits its month.
        .mockResolvedValueOnce({ volumeCount: null, final: false }),
    };

    await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(
      mocks.saveVolumeCounts.mock.calls[0]?.[1].map(
        (row: { nextCheckAt: Date }) => row.nextCheckAt,
      ),
    ).toEqual([
      new Date(now().getTime() + 7 * day),
      new Date(now().getTime() + day),
      new Date(now().getTime() + 30 * day),
    ]);
  });

  it("stops at a 429 and leaves the series it did not ask as they were", async () => {
    mocks.findSeriesToCheck.mockResolvedValue([
      series(1),
      series(2),
      series(3),
    ]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockResolvedValueOnce({ volumeCount: 5, final: false })
        .mockRejectedValueOnce(new ProviderError("mangaupdates", "http", 429)),
    };

    const summary = await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(summary).toMatchObject({ found: 3, counted: 1, stopped: true });
    expect(mangaupdates.getSeries).toHaveBeenCalledTimes(2);
    const saved = mocks.saveVolumeCounts.mock.calls[0]?.[1];
    expect(saved.map((row: { mediaId: string }) => row.mediaId)).toEqual([
      "media-1",
    ]);
  });

  it("stops when the circuit is open, before anything is sent", async () => {
    mocks.findSeriesToCheck.mockResolvedValue([series(1)]);
    const mangaupdates = {
      getSeries: vi
        .fn()
        .mockRejectedValue(new ProviderError("mangaupdates", "circuit_open")),
    };

    const summary = await refreshVolumeCounts({ db, mangaupdates }, 8, now);

    expect(summary).toMatchObject({ failed: 0, stopped: true });
    expect(mocks.saveVolumeCounts.mock.calls[0]?.[1]).toEqual([]);
  });

  // The first call takes the limit less what is given here; a series starts only while its timeout
  // is left.
  it.each([
    [seriesTimeoutMs, 3],
    [seriesTimeoutMs - 1, 1],
  ])(
    "starts a series only while its timeout is left of the time limit (%i ms left, SAG-339)",
    async (left, asked) => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      let clock = now().getTime();
      mocks.findSeriesToCheck.mockResolvedValue([
        series(1),
        series(2),
        series(3),
      ]);
      const answer = { volumeCount: 43, final: false };
      const getSeries = vi
        .fn()
        .mockImplementationOnce(async () => {
          clock += volumesTimeLimitMs - left;
          return answer;
        })
        .mockResolvedValue(answer);

      const summary = await refreshVolumeCounts(
        { db, mangaupdates: { getSeries } },
        3,
        () => new Date(clock),
      );

      expect(getSeries).toHaveBeenCalledTimes(asked);
      expect(summary).toMatchObject({ found: 3, counted: asked, failed: 0 });
      // A series not asked is not saved, so it keeps what we knew and its turn.
      expect(mocks.saveVolumeCounts.mock.calls[0]?.[1]).toHaveLength(asked);
      if (asked === 1) {
        expect(console.log).toHaveBeenCalledWith(
          JSON.stringify({ event: "volumes.time", left }),
        );
      }
    },
  );

  it("gives a series the time of a call with its retry, so a MangaUpdates that hangs opens the circuit (SAG-339)", () => {
    // Two tries of 10 s: a timeout that cut the retry short would read as a cancel, not a failure.
    expect(mangaupdatesCallMs).toBeGreaterThan(2 * 10_000);
    expect(seriesTimeoutMs).toBe(mangaupdatesCallMs);
  });

  it("takes a few series a run by default", async () => {
    mocks.findSeriesToCheck.mockResolvedValue([]);
    await refreshVolumeCounts({ db, mangaupdates: { getSeries: vi.fn() } });
    expect(mocks.findSeriesToCheck).toHaveBeenCalledWith(db, seriesPerRun);
    expect(seriesPerRun).toBe(50);
  });
});
