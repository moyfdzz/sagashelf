import { beforeEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";

import {
  hourlyCron,
  jobsForCron,
  refreshCron,
  runHourlyJobs,
  runImportJobs,
  runOutboxJobs,
  runScheduledJobs,
  runTvmazeJobs,
  tvmazeCron,
} from "./scheduled";

const mocks = vi.hoisted(() => ({
  reportJobError: vi.fn(),
  getDb: vi.fn(),
  getMediaProviders: vi.fn(),
  getWikidata: vi.fn(),
  refreshStaleMedia: vi.fn(),
  enrichWithWikidata: vi.fn(),
  syncSagas: vi.fn(),
  proposeSagaDrafts: vi.fn(),
  getTvmaze: vi.fn(),
  refreshNextEpisodes: vi.fn(),
  getMangaupdates: vi.fn(),
  refreshVolumeCounts: vi.fn(),
  getWebhooksEnabled: vi.fn(),
  deliverDueEvents: vi.fn(),
  announceNewEpisodes: vi.fn(),
  announceNewVolumes: vi.fn(),
  prunePictureUploads: vi.fn(),
  pruneContactMessages: vi.fn(),
  pruneImportJobs: vi.fn(),
  pruneProcessedWebhooks: vi.fn(),
  rollUpAnalytics: vi.fn(),
  pruneAnalyticsEvents: vi.fn(),
  processImportBatch: vi.fn(),
}));

vi.mock("../errors/report", () => ({ reportJobError: mocks.reportJobError }));
vi.mock("../runtime-env", () => ({
  getDb: mocks.getDb,
  getMediaProviders: mocks.getMediaProviders,
  getWikidata: mocks.getWikidata,
  getTvmaze: mocks.getTvmaze,
  getMangaupdates: mocks.getMangaupdates,
  getWebhooksEnabled: mocks.getWebhooksEnabled,
}));
vi.mock("../db/picture-uploads", () => ({
  prunePictureUploads: mocks.prunePictureUploads,
}));
vi.mock("../db/contact-messages", () => ({
  pruneContactMessages: mocks.pruneContactMessages,
}));
vi.mock("../db/analytics-rollup", () => ({
  rollUpAnalytics: mocks.rollUpAnalytics,
  pruneAnalyticsEvents: mocks.pruneAnalyticsEvents,
}));
vi.mock("../db/clerk-sync", () => ({
  pruneProcessedWebhooks: mocks.pruneProcessedWebhooks,
}));
vi.mock("../db/import-queue", () => ({
  pruneImportJobs: mocks.pruneImportJobs,
}));
vi.mock("./process-imports", () => ({
  processImportBatch: mocks.processImportBatch,
}));
vi.mock("../db/episode-alerts", () => ({
  announceNewEpisodes: mocks.announceNewEpisodes,
}));
vi.mock("../db/volume-alerts", () => ({
  announceNewVolumes: mocks.announceNewVolumes,
}));
vi.mock("./deliver-outbox", () => ({
  deliverDueEvents: mocks.deliverDueEvents,
}));
vi.mock("./refresh-next-episodes", () => ({
  refreshNextEpisodes: mocks.refreshNextEpisodes,
}));
vi.mock("./refresh-volume-counts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./refresh-volume-counts")>()),
  refreshVolumeCounts: mocks.refreshVolumeCounts,
}));
vi.mock("./sync-sagas", () => ({ syncSagas: mocks.syncSagas }));
vi.mock("../db/saga-drafts", () => ({
  proposeSagaDrafts: mocks.proposeSagaDrafts,
}));
vi.mock("./enrich-wikidata", () => ({
  enrichWithWikidata: mocks.enrichWithWikidata,
}));
vi.mock("./refresh-stale-media", () => ({
  refreshStaleMedia: mocks.refreshStaleMedia,
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  // Nothing came out, unless a test says so.
  mocks.announceNewEpisodes.mockResolvedValue({ episodes: 0, messages: 0 });
  mocks.announceNewVolumes.mockResolvedValue({
    series: 0,
    messages: 0,
    notifications: 0,
  });
  // Nothing to roll up or to delete, unless a test says so.
  mocks.rollUpAnalytics.mockResolvedValue({ days: 0, rows: 0, vitals: 0 });
  mocks.pruneAnalyticsEvents.mockResolvedValue(0);
});

describe("runScheduledJobs", () => {
  it("refreshes the stale titles and logs the summary", async () => {
    const db = { execute: vi.fn() };
    const providers = [{ id: "tmdb" }];
    mocks.getMediaProviders.mockReturnValue(providers);
    mocks.getDb.mockResolvedValue(db);
    mocks.refreshStaleMedia.mockResolvedValue({
      found: 2,
      refreshed: 2,
      failed: 0,
    });

    await runScheduledJobs();

    expect(mocks.refreshStaleMedia).toHaveBeenCalledWith({ db, providers });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "media.refresh_batch",
        found: 2,
        refreshed: 2,
        failed: 0,
      }),
    );
  });

  it("leaves the database asleep when there is no provider", async () => {
    mocks.getMediaProviders.mockReturnValue([]);

    await runScheduledJobs();

    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.refreshStaleMedia).not.toHaveBeenCalled();
  });

  it("logs a failure by name and does not throw", async () => {
    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    mocks.getDb.mockRejectedValue(new TypeError("no database"));

    await expect(runScheduledJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "refresh-stale-media",
        error: "TypeError",
      }),
    );
  });

  it("sends a failure to Sentry too, by the name of the job (SAG-260)", async () => {
    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    const error = new TypeError("no database");
    mocks.getDb.mockRejectedValue(error);
    mocks.reportJobError.mockClear();

    await runScheduledJobs();

    expect(mocks.reportJobError).toHaveBeenCalledWith(
      "refresh-stale-media",
      error,
    );
  });

  it("looks titles up in Wikidata after the refresh, when it is switched on", async () => {
    const db = { execute: vi.fn() };
    const wikidata = { lookup: vi.fn(), members: vi.fn() };
    mocks.getMediaProviders.mockReturnValue([]);
    mocks.getWikidata.mockReturnValue(wikidata);
    mocks.getDb.mockResolvedValue(db);
    mocks.enrichWithWikidata.mockResolvedValue({
      found: 3,
      matched: 2,
      unknown: 1,
      items: 9,
    });

    await runScheduledJobs();

    expect(mocks.enrichWithWikidata).toHaveBeenCalledWith({ db, wikidata });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "wikidata.batch",
        found: 3,
        matched: 2,
        unknown: 1,
        items: 9,
      }),
    );
  });

  it("does not look anything up when Wikidata is off", async () => {
    mocks.getMediaProviders.mockReturnValue([]);
    mocks.getWikidata.mockReturnValue(null);

    await runScheduledJobs();

    expect(mocks.enrichWithWikidata).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("runs the Wikidata job even when the refresh fails, and logs each failure by name", async () => {
    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.refreshStaleMedia.mockRejectedValue(new TypeError("boom"));
    mocks.getWikidata.mockReturnValue({});
    mocks.enrichWithWikidata.mockRejectedValue(new RangeError("slow"));

    await expect(runScheduledJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "refresh-stale-media",
        error: "TypeError",
      }),
    );
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "enrich-wikidata",
        error: "RangeError",
      }),
    );
  });

  it("syncs the curated sagas after the Wikidata job, when it is switched on (SAG-25)", async () => {
    const db = { execute: vi.fn() };
    const wikidata = { lookup: vi.fn(), members: vi.fn() };
    mocks.getMediaProviders.mockReturnValue([]);
    mocks.getWikidata.mockReturnValue(wikidata);
    mocks.getDb.mockResolvedValue(db);
    mocks.enrichWithWikidata.mockResolvedValue({
      found: 0,
      matched: 0,
      unknown: 0,
      items: 0,
    });
    mocks.syncSagas.mockResolvedValue({ sagas: 21, items: 160 });

    await runScheduledJobs();

    expect(mocks.syncSagas).toHaveBeenCalledWith({ db, wikidata });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "sagas.sync", sagas: 21, items: 160 }),
    );
  });

  it("logs a failure of the saga sync by name and does not throw", async () => {
    mocks.getMediaProviders.mockReturnValue([]);
    mocks.getWikidata.mockReturnValue({});
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.enrichWithWikidata.mockResolvedValue({});
    mocks.syncSagas.mockRejectedValue(new SyntaxError("bad"));

    await expect(runScheduledJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "sync-sagas",
        error: "SyntaxError",
      }),
    );
  });

  it("does not sync sagas when Wikidata is off", async () => {
    mocks.getMediaProviders.mockReturnValue([]);
    mocks.getWikidata.mockReturnValue(null);

    await runScheduledJobs();

    expect(mocks.syncSagas).not.toHaveBeenCalled();
  });

  describe("the drafts of sagas (SAG-92)", () => {
    const db = { execute: vi.fn() };
    const setUp = (sync: { sagas: number; items: number }) => {
      mocks.getMediaProviders.mockReturnValue([]);
      mocks.getWikidata.mockReturnValue({});
      mocks.getDb.mockResolvedValue(db);
      mocks.enrichWithWikidata.mockResolvedValue({});
      mocks.syncSagas.mockResolvedValue(sync);
    };

    it("proposes drafts and logs how many", async () => {
      setUp({ sagas: 0, items: 0 });
      mocks.proposeSagaDrafts.mockResolvedValue(2);

      await runScheduledJobs();

      expect(mocks.proposeSagaDrafts).toHaveBeenCalledWith(db);
      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({ event: "sagas.drafts", created: 2 }),
      );
    });

    it("says nothing when no draft was made", async () => {
      setUp({ sagas: 0, items: 0 });
      mocks.proposeSagaDrafts.mockResolvedValue(0);

      await runScheduledJobs();

      expect(console.log).not.toHaveBeenCalledWith(
        expect.stringContaining("sagas.drafts"),
      );
    });

    it("proposes them in a busy run too, now that a run has 10,000 subrequests (SAG-332)", async () => {
      setUp({ sagas: 21, items: 160 });
      mocks.proposeSagaDrafts.mockResolvedValue(0);

      await runScheduledJobs();

      expect(mocks.proposeSagaDrafts).toHaveBeenCalledWith(db);
    });

    it("waits for a sync that did not fail, so a saga it could not save is not drafted (SAG-332)", async () => {
      setUp({ sagas: 0, items: 0 });
      mocks.syncSagas.mockRejectedValue(new TypeError("down"));

      await runScheduledJobs();

      expect(mocks.proposeSagaDrafts).not.toHaveBeenCalled();
    });

    it("leaves the database asleep where Wikidata is off", async () => {
      setUp({ sagas: 0, items: 0 });
      mocks.getWikidata.mockReturnValue(undefined);

      await runScheduledJobs();

      expect(mocks.proposeSagaDrafts).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
    });

    it("logs a failure by name and does not throw", async () => {
      setUp({ sagas: 0, items: 0 });
      mocks.proposeSagaDrafts.mockRejectedValue(new RangeError("slow"));

      await expect(runScheduledJobs()).resolves.toBeUndefined();

      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({
          event: "job.failed",
          job: "propose-saga-drafts",
          error: "RangeError",
        }),
      );
    });
  });
});

/** The minute and the hours a cron string fires at, as it is written. */
const partsOf = (cron: string) => {
  const [minute, hour] = cron.split(" ");
  return { minute: Number(minute), hour };
};

describe("the Cron Triggers in one window of the hour (SAG-331)", () => {
  it("are the three of wrangler.jsonc, and no other", () => {
    const config = readFileSync("wrangler.jsonc", "utf8");
    const declared =
      /"crons": \[([^\]]*)\],\n {2}\},\n {2}"observability"/.exec(config)?.[1];

    expect(
      declared
        ?.split(",")
        .map((item) => item.trim().replaceAll('"', ""))
        .filter(Boolean),
    ).toEqual([refreshCron, hourlyCron, tvmazeCron]);
    expect(new Set([refreshCron, hourlyCron, tvmazeCron]).size).toBe(3);
  });

  it("fire within 10 minutes of each other, so the database wakes once an hour", () => {
    const minutes = [refreshCron, hourlyCron, tvmazeCron].map(
      (cron) => partsOf(cron).minute,
    );

    // Written by hand: the window is minutes 10 to 20.
    expect(minutes).toEqual([10, 15, 20]);
    expect(partsOf(hourlyCron).hour).toBe("*");
    expect(partsOf(refreshCron).hour).toBe("*/6");
    expect(partsOf(tvmazeCron).hour).toBe("*/6");
  });

  it("starts the clean-ups after the longest refresh, so the two of every 6 hours never overlap", () => {
    // The refresh keeps to 5 minutes and Wikidata to 50 seconds: 6 minutes at most.
    expect(
      partsOf(tvmazeCron).minute - partsOf(refreshCron).minute,
    ).toBeGreaterThanOrEqual(6);
  });
});

describe("the Cron Trigger of the clean-ups and the next episodes (SAG-90)", () => {
  it("asks TVmaze for the next episodes with its own client and logs the summary", async () => {
    const db = { execute: vi.fn() };
    const tvmaze = { getShow: vi.fn() };
    mocks.getTvmaze.mockReturnValue(tvmaze);
    mocks.getDb.mockResolvedValue(db);
    mocks.refreshNextEpisodes.mockResolvedValue({
      found: 4,
      saved: 3,
      withNext: 2,
      failed: 1,
      stopped: false,
    });

    await runTvmazeJobs();

    expect(mocks.refreshNextEpisodes).toHaveBeenCalledWith({ db, tvmaze });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "tvmaze.batch",
        found: 4,
        saved: 3,
        withNext: 2,
        failed: 1,
        stopped: false,
      }),
    );
  });

  it("with TVmaze off, only deletes the old records of picture uploads", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue(null);
    mocks.getDb.mockResolvedValue(db);
    mocks.prunePictureUploads.mockResolvedValue(3);

    await runTvmazeJobs();

    expect(mocks.prunePictureUploads).toHaveBeenCalledWith(db);
    expect(mocks.refreshNextEpisodes).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "picture_uploads.pruned", deleted: 3 }),
    );
  });

  it("deletes the old messages of the contact page too, and goes on when that fails (SAG-110)", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue(db);
    mocks.prunePictureUploads.mockResolvedValue(0);
    mocks.pruneContactMessages.mockResolvedValue(2);
    mocks.refreshNextEpisodes.mockResolvedValue({});

    await runTvmazeJobs();

    expect(mocks.pruneContactMessages).toHaveBeenCalledWith(db);
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "contact_messages.pruned", deleted: 2 }),
    );

    mocks.pruneContactMessages.mockRejectedValue(new TypeError("no table"));
    mocks.refreshNextEpisodes.mockClear();
    await expect(runTvmazeJobs()).resolves.toBeUndefined();
    expect(mocks.refreshNextEpisodes).toHaveBeenCalled();
  });

  it("deletes the imports older than 30 days too, and goes on when that fails (SAG-241)", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue(db);
    mocks.prunePictureUploads.mockResolvedValue(0);
    mocks.pruneContactMessages.mockResolvedValue(0);
    mocks.pruneImportJobs.mockResolvedValue(4);
    mocks.refreshNextEpisodes.mockResolvedValue({});

    await runTvmazeJobs();

    expect(mocks.pruneImportJobs).toHaveBeenCalledWith(db);
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "import_jobs.pruned", deleted: 4 }),
    );

    mocks.pruneImportJobs.mockRejectedValue(new TypeError("no table"));
    mocks.refreshNextEpisodes.mockClear();
    await expect(runTvmazeJobs()).resolves.toBeUndefined();
    expect(mocks.refreshNextEpisodes).toHaveBeenCalled();
  });

  it("deletes the ids of old Clerk events too, and goes on when that fails (SAG-198)", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue(db);
    mocks.prunePictureUploads.mockResolvedValue(0);
    mocks.pruneContactMessages.mockResolvedValue(0);
    mocks.pruneImportJobs.mockResolvedValue(0);
    mocks.pruneProcessedWebhooks.mockResolvedValue(5);
    mocks.refreshNextEpisodes.mockResolvedValue({});

    await runTvmazeJobs();

    expect(mocks.pruneProcessedWebhooks).toHaveBeenCalledWith(db);
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "processed_webhooks.pruned", deleted: 5 }),
    );

    vi.mocked(console.log).mockClear();
    mocks.pruneProcessedWebhooks.mockResolvedValue(0);
    await runTvmazeJobs();
    expect(console.log).not.toHaveBeenCalledWith(
      expect.stringContaining("processed_webhooks.pruned"),
    );

    mocks.pruneProcessedWebhooks.mockRejectedValue(new TypeError("no table"));
    mocks.refreshNextEpisodes.mockClear();
    await expect(runTvmazeJobs()).resolves.toBeUndefined();
    expect(mocks.refreshNextEpisodes).toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "prune-processed-webhooks",
        error: "TypeError",
      }),
    );
  });

  it("rolls up the analytics, and logs only when it did something (SAG-24)", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue(null);
    mocks.getDb.mockResolvedValue(db);

    await runTvmazeJobs();
    expect(mocks.rollUpAnalytics).toHaveBeenCalledWith(db);
    expect(console.log).not.toHaveBeenCalledWith(
      expect.stringContaining("analytics.rolled_up"),
    );

    mocks.rollUpAnalytics.mockResolvedValue({ days: 2, rows: 40, vitals: 7 });
    await runTvmazeJobs();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "analytics.rolled_up",
        days: 2,
        rows: 40,
        vitals: 7,
      }),
    );
  });

  it("deletes the old raw events of the analytics after rolling up, and logs only when it deleted", async () => {
    const db = { execute: vi.fn() };
    const order: string[] = [];
    mocks.getTvmaze.mockReturnValue(null);
    mocks.getDb.mockResolvedValue(db);
    mocks.rollUpAnalytics.mockImplementation(async () => {
      order.push("roll up");
      return { days: 0, rows: 0, vitals: 0 };
    });
    mocks.pruneAnalyticsEvents.mockImplementation(async () => {
      order.push("prune");
      return 12;
    });

    await runTvmazeJobs();

    expect(order).toEqual(["roll up", "prune"]);
    expect(mocks.pruneAnalyticsEvents).toHaveBeenCalledWith(db);
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "analytics_events.pruned", deleted: 12 }),
    );
  });

  it("logs a failure of the analytics by name, and the other jobs still run", async () => {
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.rollUpAnalytics.mockRejectedValue(new TypeError("no table"));
    mocks.pruneAnalyticsEvents.mockRejectedValue(new RangeError("no table"));
    mocks.refreshNextEpisodes.mockResolvedValue({});

    await expect(runTvmazeJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "roll-up-analytics",
        error: "TypeError",
      }),
    );
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "prune-analytics-events",
        error: "RangeError",
      }),
    );
    expect(mocks.refreshNextEpisodes).toHaveBeenCalled();
  });

  it("still looks for the episodes when deleting the records fails", async () => {
    const db = { execute: vi.fn() };
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue(db);
    mocks.prunePictureUploads.mockRejectedValue(new TypeError("no table"));
    mocks.refreshNextEpisodes.mockResolvedValue({});

    await expect(runTvmazeJobs()).resolves.toBeUndefined();

    expect(mocks.refreshNextEpisodes).toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "prune-picture-uploads",
        error: "TypeError",
      }),
    );
  });

  it("logs a failure by name and does not throw", async () => {
    mocks.getTvmaze.mockReturnValue({});
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.refreshNextEpisodes.mockRejectedValue(new TypeError("no table"));

    await expect(runTvmazeJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "refresh-next-episodes",
        error: "TypeError",
      }),
    );
  });

  it("asks MangaUpdates for the volumes after the episodes, with TVmaze off too (SAG-327)", async () => {
    const db = { execute: vi.fn() };
    const mangaupdates = { getSeries: vi.fn() };
    const order: string[] = [];
    mocks.getTvmaze.mockReturnValue({});
    mocks.getMangaupdates.mockReturnValue(mangaupdates);
    mocks.getDb.mockResolvedValue(db);
    mocks.refreshNextEpisodes.mockImplementation(async () => {
      order.push("episodes");
      return {};
    });
    const summary = {
      found: 3,
      counted: 2,
      noCount: 1,
      failed: 0,
      stopped: false,
    };
    mocks.refreshVolumeCounts.mockImplementation(async () => {
      order.push("volumes");
      return summary;
    });

    await runTvmazeJobs();

    expect(order).toEqual(["episodes", "volumes"]);
    expect(mocks.refreshVolumeCounts).toHaveBeenCalledWith({
      db,
      mangaupdates,
    });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "volumes.batch", ...summary }),
    );

    mocks.getTvmaze.mockReturnValue(null);
    mocks.refreshVolumeCounts.mockClear();
    await runTvmazeJobs();
    expect(mocks.refreshVolumeCounts).toHaveBeenCalledTimes(1);
  });

  it("asks MangaUpdates nothing when it is off, and survives its failure", async () => {
    mocks.getTvmaze.mockReturnValue(null);
    mocks.getMangaupdates.mockReturnValue(null);
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });

    await runTvmazeJobs();
    expect(mocks.refreshVolumeCounts).not.toHaveBeenCalled();

    mocks.getMangaupdates.mockReturnValue({});
    mocks.refreshVolumeCounts.mockRejectedValue(new TypeError("no table"));
    await expect(runTvmazeJobs()).resolves.toBeUndefined();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "refresh-volume-counts",
        error: "TypeError",
      }),
    );
  });

  it("does not run the jobs of the first trigger", async () => {
    mocks.getTvmaze.mockReturnValue(null);

    await runTvmazeJobs();

    expect(mocks.getMediaProviders).not.toHaveBeenCalled();
    expect(mocks.enrichWithWikidata).not.toHaveBeenCalled();
    expect(mocks.syncSagas).not.toHaveBeenCalled();
  });
});

describe("the delivery of the hourly Cron Trigger (SAG-27)", () => {
  it("is hourly, not every minute, so the database can sleep between runs", () => {
    // `15 * * * *`: minute 15 of every hour. A cron that fires every minute starts with `*`.
    expect(hourlyCron).toBe("15 * * * *");
    expect(hourlyCron.startsWith("*")).toBe(false);
    expect(hourlyCron.split(" ")[1]).toBe("*");
  });

  it("delivers the events that are due and logs the summary", async () => {
    const db = { execute: vi.fn() };
    const summary = {
      found: 3,
      delivered: 2,
      retried: 1,
      failed: 0,
      paused: 0,
      disabled: 0,
      skipped: 0,
      errors: 0,
    };
    mocks.getWebhooksEnabled.mockReturnValue(true);
    mocks.getDb.mockResolvedValue(db);
    mocks.deliverDueEvents.mockResolvedValue(summary);

    await runOutboxJobs();

    expect(mocks.deliverDueEvents).toHaveBeenCalledWith({ db });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "webhooks.batch", ...summary }),
    );
  });

  it("leaves the database asleep, and sends nothing, when the webhooks are off", async () => {
    mocks.getWebhooksEnabled.mockReturnValue(false);

    await runOutboxJobs();

    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.deliverDueEvents).not.toHaveBeenCalled();
    expect(mocks.announceNewEpisodes).not.toHaveBeenCalled();
    expect(mocks.announceNewVolumes).not.toHaveBeenCalled();
  });

  describe("the episodes that came out (SAG-28)", () => {
    it("announces them before it delivers, so a new episode goes in the same run", async () => {
      const db = { execute: vi.fn() };
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue(db);
      mocks.deliverDueEvents.mockResolvedValue({ found: 0 });

      await runOutboxJobs();

      expect(mocks.announceNewEpisodes).toHaveBeenCalledWith(db);
      expect(
        mocks.announceNewEpisodes.mock.invocationCallOrder[0],
      ).toBeLessThan(mocks.deliverDueEvents.mock.invocationCallOrder[0] ?? 0);
    });

    it("opens the database once for both, since each open is a subrequest", async () => {
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue({ execute: vi.fn() });
      mocks.deliverDueEvents.mockResolvedValue({ found: 0 });

      await runOutboxJobs();

      expect(mocks.getDb).toHaveBeenCalledTimes(1);
    });

    it("logs how many came out and how many messages that made, and says nothing when none did", async () => {
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue({ execute: vi.fn() });
      mocks.deliverDueEvents.mockResolvedValue({ found: 0 });

      await runOutboxJobs();
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
        "episodes.announced",
      );

      mocks.announceNewEpisodes.mockResolvedValue({ episodes: 4, messages: 2 });
      await runOutboxJobs();
      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({
          event: "episodes.announced",
          episodes: 4,
          messages: 2,
        }),
      );
    });

    it("logs a failure of the announcement by name and still delivers what was waiting", async () => {
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue({ execute: vi.fn() });
      mocks.announceNewEpisodes.mockRejectedValue(
        new TypeError('column "announced_stamp" does not exist'),
      );
      mocks.deliverDueEvents.mockResolvedValue({ found: 1 });

      await expect(runOutboxJobs()).resolves.toBeUndefined();

      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({
          event: "job.failed",
          job: "announce-episodes",
          error: "TypeError",
        }),
      );
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
        "announced_stamp",
      );
      expect(mocks.deliverDueEvents).toHaveBeenCalledTimes(1);
    });
  });

  describe("the new volumes of manga (SAG-103)", () => {
    it("announces them after the episodes and before it delivers, on the same database", async () => {
      const db = { execute: vi.fn() };
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue(db);
      mocks.deliverDueEvents.mockResolvedValue({ found: 0 });

      await runOutboxJobs();

      expect(mocks.announceNewVolumes).toHaveBeenCalledWith(db);
      expect(mocks.getDb).toHaveBeenCalledTimes(1);
      const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
        mock.mock.invocationCallOrder[0] ?? 0;
      expect(order(mocks.announceNewEpisodes)).toBeLessThan(
        order(mocks.announceNewVolumes),
      );
      expect(order(mocks.announceNewVolumes)).toBeLessThan(
        order(mocks.deliverDueEvents),
      );
    });

    it("logs what it told only when a series had a new volume", async () => {
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue({ execute: vi.fn() });
      mocks.deliverDueEvents.mockResolvedValue({ found: 0 });

      await runOutboxJobs();
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
        "volumes.announced",
      );

      const told = { series: 2, messages: 1, notifications: 3 };
      mocks.announceNewVolumes.mockResolvedValue(told);
      await runOutboxJobs();
      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({ event: "volumes.announced", ...told }),
      );
    });

    it("logs a failure by name and still delivers, and a failure of the episodes does not stop it", async () => {
      mocks.getWebhooksEnabled.mockReturnValue(true);
      mocks.getDb.mockResolvedValue({ execute: vi.fn() });
      mocks.announceNewEpisodes.mockRejectedValue(new TypeError("episodes"));
      mocks.announceNewVolumes.mockRejectedValue(
        new TypeError('column "announced_count" does not exist'),
      );
      mocks.deliverDueEvents.mockResolvedValue({ found: 1 });

      await expect(runOutboxJobs()).resolves.toBeUndefined();

      expect(mocks.announceNewVolumes).toHaveBeenCalledTimes(1);
      expect(console.log).toHaveBeenCalledWith(
        JSON.stringify({
          event: "job.failed",
          job: "announce-volumes",
          error: "TypeError",
        }),
      );
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
        "announced_count",
      );
      expect(mocks.deliverDueEvents).toHaveBeenCalledTimes(1);
    });
  });

  it("logs a failure by name, with nothing else, and does not throw", async () => {
    mocks.getWebhooksEnabled.mockReturnValue(true);
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.deliverDueEvents.mockRejectedValue(
      new TypeError("https://discord.com/api/webhooks/1/secret"),
    );

    await expect(runOutboxJobs()).resolves.toBeUndefined();

    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: "job.failed",
        job: "deliver-outbox",
        error: "TypeError",
      }),
    );
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      "secret",
    );
  });

  it("does not run the jobs of the other two triggers", async () => {
    mocks.getWebhooksEnabled.mockReturnValue(false);

    await runOutboxJobs();

    expect(mocks.getMediaProviders).not.toHaveBeenCalled();
    expect(mocks.getTvmaze).not.toHaveBeenCalled();
    expect(mocks.enrichWithWikidata).not.toHaveBeenCalled();
  });
});

describe("the import queue of the hourly Cron Trigger (SAG-241)", () => {
  it("runs after the delivery, in the same invocation, also when the webhooks are off (SAG-331)", async () => {
    const order: string[] = [];
    mocks.getWebhooksEnabled.mockReturnValue(true);
    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.deliverDueEvents.mockImplementation(async () => {
      order.push("delivery");
      return { found: 0 };
    });
    mocks.processImportBatch.mockImplementation(async () => {
      order.push("imports");
      return { taken: 0 };
    });

    await runHourlyJobs();
    expect(order).toEqual(["delivery", "imports"]);

    mocks.getWebhooksEnabled.mockReturnValue(false);
    await runHourlyJobs();
    expect(order).toEqual(["delivery", "imports", "imports"]);
  });

  it("still runs when the delivery fails", async () => {
    mocks.getWebhooksEnabled.mockReturnValue(true);
    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    mocks.getDb.mockResolvedValue({ execute: vi.fn() });
    mocks.deliverDueEvents.mockRejectedValue(new TypeError("down"));
    mocks.processImportBatch.mockResolvedValue({ taken: 0 });

    await expect(runHourlyJobs()).resolves.toBeUndefined();

    expect(mocks.processImportBatch).toHaveBeenCalledTimes(1);
  });

  it("saves the waiting titles and logs the summary only when it took some", async () => {
    const db = { execute: vi.fn() };
    const providers = [{ id: "tmdb" }];
    mocks.getMediaProviders.mockReturnValue(providers);
    mocks.getDb.mockResolvedValue(db);
    mocks.processImportBatch.mockResolvedValue({ taken: 0 });

    await runImportJobs();

    expect(mocks.processImportBatch).toHaveBeenCalledWith({ db, providers });
    expect(console.log).not.toHaveBeenCalled();

    mocks.processImportBatch.mockResolvedValue({ taken: 3, added: 2 });
    await runImportJobs();
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: "imports.batch", taken: 3, added: 2 }),
    );
  });

  it("leaves the database asleep without a provider, and never throws", async () => {
    mocks.getMediaProviders.mockReturnValue([]);
    await runImportJobs();
    expect(mocks.getDb).not.toHaveBeenCalled();

    mocks.getMediaProviders.mockReturnValue([{ id: "tmdb" }]);
    mocks.getDb.mockRejectedValue(new TypeError("down"));
    await expect(runImportJobs()).resolves.toBeUndefined();
  });
});

describe("jobsForCron (SAG-27)", () => {
  it("gives each Cron Trigger its own job, told apart by the string it fired with", () => {
    expect(jobsForCron(refreshCron)).toBe(runScheduledJobs);
    expect(jobsForCron(tvmazeCron)).toBe(runTvmazeJobs);
    expect(jobsForCron(hourlyCron)).toBe(runHourlyJobs);
  });

  it("runs the jobs of the first trigger for a string it does not know, as before", () => {
    expect(jobsForCron("* * * * *")).toBe(runScheduledJobs);
    expect(jobsForCron("")).toBe(runScheduledJobs);
  });
});
