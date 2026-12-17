import { pruneAnalyticsEvents, rollUpAnalytics } from "../db/analytics-rollup";
import { pruneProcessedWebhooks } from "../db/clerk-sync";
import { pruneContactMessages } from "../db/contact-messages";
import { announceNewEpisodes } from "../db/episode-alerts";
import { announceNewVolumes } from "../db/volume-alerts";
import { pruneImportJobs } from "../db/import-queue";
import { prunePictureUploads } from "../db/picture-uploads";
import { proposeSagaDrafts } from "../db/saga-drafts";
import { reportJobError } from "../errors/report";
import { countOutgoingCalls } from "../providers/http";
import {
  getDb,
  getMangaupdates,
  getMediaProviders,
  getTvmaze,
  getWebhooksEnabled,
  getWikidata,
} from "../runtime-env";
import { deliverDueEvents } from "./deliver-outbox";
import { refreshNextEpisodes } from "./refresh-next-episodes";
import {
  refreshVolumeCounts,
  seriesWithinBudget,
} from "./refresh-volume-counts";
import { enrichWithWikidata } from "./enrich-wikidata";
import { processImportBatch } from "./process-imports";
import { refreshStaleMedia } from "./refresh-stale-media";
import { syncSagas } from "./sync-sagas";

/**
 * The second Cron Trigger (SAG-90, ADR-027): the next episodes. It has an invocation of its own, so
 * it has its own 50 subrequests, which the first one has used. It must be the string of
 * `triggers.crons` in wrangler.jsonc; a test keeps the two equal.
 */
export const tvmazeCron = "30 */6 * * *";

/**
 * The third Cron Trigger (SAG-27, ADR-029): the delivery of webhook events. It is hourly and not every
 * minute: the Neon Free plan pauses the compute after 5 minutes without a query and gives 100
 * compute hours a month (ADR-012, read again 2026-11-02), so a query every minute would keep it
 * awake and use them up. It has an invocation of its own, so its own 50 subrequests. It must be the
 * string of `triggers.crons` in wrangler.jsonc; a test keeps the three equal.
 */
export const outboxCron = "15 * * * *";

/**
 * The fourth Cron Trigger (SAG-241, ADR-047): the queue of the titles of an import. Every 15
 * minutes, at 5, 20, 35 and 50, so it never starts with another one, and 5 titles a run is about 480
 * a day, more than the 300 a day a person may bring. It has an invocation of its own, so its own 50
 * subrequests. It must be the string of `triggers.crons` in wrangler.jsonc; a test keeps the four
 * equal.
 */
export const importCron = "5,20,35,50 * * * *";

const logJobFailed = (job: string, error: unknown) => {
  console.log(
    JSON.stringify({
      event: "job.failed",
      job,
      error: error instanceof Error ? error.name : "unknown",
    }),
  );
  // Also to Sentry where the deployment has it (SAG-260, ADR-087).
  reportJobError(job, error);
};

/**
 * What the Cron Trigger runs (ADR-007: one `scheduled` handler that dispatches small jobs). A
 * failure is logged by name and never thrown, so one job cannot break the next one.
 */
export async function runScheduledJobs(): Promise<void> {
  try {
    const providers = getMediaProviders();
    // Without a provider there is nothing to refresh, and the database stays asleep.
    if (providers.length > 0) {
      const summary = await refreshStaleMedia({
        db: await getDb(),
        providers,
      });
      console.log(JSON.stringify({ event: "media.refresh_batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("refresh-stale-media", error);
  }

  // After the refresh, which fills the ids this job looks titles up by (SAG-16, ADR-025).
  try {
    const wikidata = getWikidata();
    if (wikidata) {
      const summary = await enrichWithWikidata({ db: await getDb(), wikidata });
      console.log(JSON.stringify({ event: "wikidata.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("enrich-wikidata", error);
  }

  // The curated sagas (SAG-25, ADR-026). With nothing to do it costs one subrequest.
  let sagasSynced = false;
  try {
    const wikidata = getWikidata();
    if (wikidata) {
      const summary = await syncSagas({ db: await getDb(), wikidata });
      console.log(JSON.stringify({ event: "sagas.sync", ...summary }));
      sagasSynced = true;
    }
  } catch (error) {
    logJobFailed("sync-sagas", error);
  }

  // Drafts for an administrator to review (SAG-92), from what Wikidata brought, so only where it is
  // on: a deployment without it leaves the database asleep. Only after a sync that did not fail, so a
  // curated saga it could not save is never proposed again as a draft. They also waited for a run in
  // which the sync had nothing to do while a run had 50 subrequests; Workers Paid gives 10,000, and
  // `saveSagas` saves the members of each saga, so items still to describe do not matter (SAG-332).
  try {
    if (sagasSynced) {
      const created = await proposeSagaDrafts(await getDb());
      if (created > 0) {
        console.log(JSON.stringify({ event: "sagas.drafts", created }));
      }
    }
  } catch (error) {
    logJobFailed("propose-saga-drafts", error);
  }
}

/**
 * What the second Cron Trigger runs: the records of picture uploads, the messages of the contact
 * page, the finished import jobs and the ids of the Clerk events handled, past their time, the
 * analytics (the days that are over rolled up, then the raw events past 13 months deleted), then
 * the next episode of the series that are due, then the number of volumes of the manga that are due
 * (SAG-327). They go here because this one always runs, and the hourly one does not when the
 * webhooks are off. Six subrequests, the 23 of the episodes and the 10 of the volumes: 39, and 40
 * with the count of the provider calls.
 */
export async function runTvmazeJobs(): Promise<void> {
  const callsAtStart = countOutgoingCalls();
  // The six statements of the clean-ups, which always run.
  let statements = 6;
  try {
    const deleted = await prunePictureUploads(await getDb());
    if (deleted > 0) {
      console.log(JSON.stringify({ event: "picture_uploads.pruned", deleted }));
    }
  } catch (error) {
    logJobFailed("prune-picture-uploads", error);
  }
  try {
    const deleted = await pruneContactMessages(await getDb());
    if (deleted > 0) {
      console.log(
        JSON.stringify({ event: "contact_messages.pruned", deleted }),
      );
    }
  } catch (error) {
    logJobFailed("prune-contact-messages", error);
  }
  try {
    const deleted = await pruneImportJobs(await getDb());
    if (deleted > 0) {
      console.log(JSON.stringify({ event: "import_jobs.pruned", deleted }));
    }
  } catch (error) {
    logJobFailed("prune-import-jobs", error);
  }
  try {
    const deleted = await pruneProcessedWebhooks(await getDb());
    if (deleted > 0) {
      console.log(
        JSON.stringify({ event: "processed_webhooks.pruned", deleted }),
      );
    }
  } catch (error) {
    logJobFailed("prune-processed-webhooks", error);
  }
  // The analytics (SAG-24, ADR-050): the days that are over are rolled up, and then the raw events
  // past 13 months are deleted, only those of a day that was rolled up. The order matters.
  try {
    const summary = await rollUpAnalytics(await getDb());
    if (summary.days > 0) {
      console.log(JSON.stringify({ event: "analytics.rolled_up", ...summary }));
    }
  } catch (error) {
    logJobFailed("roll-up-analytics", error);
  }
  try {
    const deleted = await pruneAnalyticsEvents(await getDb());
    if (deleted > 0) {
      console.log(
        JSON.stringify({ event: "analytics_events.pruned", deleted }),
      );
    }
  } catch (error) {
    logJobFailed("prune-analytics-events", error);
  }
  try {
    const tvmaze = getTvmaze();
    if (tvmaze) {
      // The list and at most two saves (`showsPerRun`).
      statements += 3;
      const summary = await refreshNextEpisodes({ db: await getDb(), tvmaze });
      console.log(JSON.stringify({ event: "tvmaze.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("refresh-next-episodes", error);
  }
  try {
    const mangaupdates = getMangaupdates();
    const limit = seriesWithinBudget(
      statements + countOutgoingCalls() - callsAtStart,
    );
    if (mangaupdates && limit === 0) {
      console.log(JSON.stringify({ event: "volumes.budget_spent" }));
    } else if (mangaupdates) {
      const summary = await refreshVolumeCounts(
        { db: await getDb(), mangaupdates },
        limit,
      );
      console.log(JSON.stringify({ event: "volumes.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("refresh-volume-counts", error);
  }
}

/**
 * What the third Cron Trigger runs: the episodes that came out and the new volumes of manga are
 * announced, and then the webhook events that are due are delivered, the new ones included (ADR-029,
 * ADR-030, ADR-082). With the webhooks switched off it does not even open the database, so a
 * deployment without them costs nothing.
 *
 * Each announcement is one statement, so they add 2 subrequests to the 42 of a full delivery: 44 of
 * the 50. They run first so what came out is delivered in this same run, and a failure of one is
 * logged and never stops the other or the delivery of what was already waiting.
 */
export async function runOutboxJobs(): Promise<void> {
  try {
    if (!getWebhooksEnabled()) return;
    const db = await getDb();
    try {
      const announced = await announceNewEpisodes(db);
      if (announced.episodes > 0) {
        console.log(
          JSON.stringify({ event: "episodes.announced", ...announced }),
        );
      }
    } catch (error) {
      logJobFailed("announce-episodes", error);
    }
    try {
      const announced = await announceNewVolumes(db);
      if (announced.series > 0) {
        console.log(
          JSON.stringify({ event: "volumes.announced", ...announced }),
        );
      }
    } catch (error) {
      logJobFailed("announce-volumes", error);
    }
    const summary = await deliverDueEvents({ db });
    console.log(JSON.stringify({ event: "webhooks.batch", ...summary }));
  } catch (error) {
    logJobFailed("deliver-outbox", error);
  }
}

/**
 * What the fourth Cron Trigger runs: a few titles of the imports that wait are saved and written to
 * the library, inside each person's daily budget. Without a provider there is nothing to ask for
 * and the database stays asleep. At most 46 of the 50 subrequests (see `processImportBatch`).
 */
export async function runImportJobs(): Promise<void> {
  try {
    const providers = getMediaProviders();
    if (providers.length === 0) return;
    const summary = await processImportBatch({
      db: await getDb(),
      providers,
    });
    if (summary.taken > 0) {
      console.log(JSON.stringify({ event: "imports.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("process-imports", error);
  }
}

/**
 * The job a Cron Trigger runs, told apart by the string it fired with. Anything that is not one of
 * the other three runs the first one's jobs, as it did before there were more.
 */
export function jobsForCron(cron: string): () => Promise<void> {
  if (cron === tvmazeCron) return runTvmazeJobs;
  if (cron === outboxCron) return runOutboxJobs;
  if (cron === importCron) return runImportJobs;
  return runScheduledJobs;
}
