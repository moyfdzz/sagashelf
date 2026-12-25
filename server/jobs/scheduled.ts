import { pruneAnalyticsEvents, rollUpAnalytics } from "../db/analytics-rollup";
import { pruneProcessedWebhooks } from "../db/clerk-sync";
import { pruneContactMessages } from "../db/contact-messages";
import { announceNewEpisodes } from "../db/episode-alerts";
import { announceNewVolumes } from "../db/volume-alerts";
import { pruneImportJobs } from "../db/import-queue";
import { prunePictureUploads } from "../db/picture-uploads";
import { proposeSagaDrafts } from "../db/saga-drafts";
import { reportJobError } from "../errors/report";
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
import { refreshVolumeCounts } from "./refresh-volume-counts";
import { enrichWithWikidata } from "./enrich-wikidata";
import { processImportBatch } from "./process-imports";
import { refreshStaleMedia } from "./refresh-stale-media";
import { syncSagas } from "./sync-sagas";

/**
 * The three Cron Triggers fire inside one window of each hour, from minute 10 to minute 20
 * (SAG-331, ADR-090). The Neon Free plan pauses the compute 5 minutes after the last query and
 * gives 100 compute hours a month (ADR-012): triggers spread over the hour (0, 5, 15, 20, 30, 35
 * and 50, as they were) woke it four or five times an hour, about 25 minutes of each one. Each
 * string must be one of `triggers.crons` in wrangler.jsonc; a test keeps them equal.
 *
 * The first one, every 6 hours (SAG-16): the refresh of the titles, Wikidata and the sagas.
 */
export const refreshCron = "10 */6 * * *";

/**
 * The hourly one (SAG-27, ADR-029; SAG-241, ADR-047): the delivery of webhook events, then the queue
 * of the titles of an import, one after the other in one invocation, so the two never overlap and
 * the database wakes once. Hourly and not every minute, so the database can sleep between runs.
 */
export const hourlyCron = "15 * * * *";

/**
 * The other one of every 6 hours (SAG-90, ADR-027): the clean-ups and the next episodes. Ten minutes
 * after the refresh, which takes 6 at most, so the two do not overlap. Each trigger is an invocation
 * of its own, with its own subrequests and 15 minutes (ADR-088).
 */
export const tvmazeCron = "20 */6 * * *";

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
 * What the Cron Trigger of the clean-ups runs: the records of picture uploads, the messages of the contact
 * page, the finished import jobs and the ids of the Clerk events handled, past their time, the
 * analytics (the days that are over rolled up, then the raw events past 13 months deleted), then
 * the next episode of the series that are due, then the number of volumes of the manga that are due
 * (SAG-327). They go here because every job of this one always runs, and the delivery of the hourly
 * one does not when the webhooks are off. Each job that calls a provider keeps a time limit of its own (SAG-339), so the
 * whole run stays well inside the 15 minutes of a Cron Trigger.
 */
export async function runTvmazeJobs(): Promise<void> {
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
      const summary = await refreshNextEpisodes({ db: await getDb(), tvmaze });
      console.log(JSON.stringify({ event: "tvmaze.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("refresh-next-episodes", error);
  }
  try {
    const mangaupdates = getMangaupdates();
    if (mangaupdates) {
      const summary = await refreshVolumeCounts({
        db: await getDb(),
        mangaupdates,
      });
      console.log(JSON.stringify({ event: "volumes.batch", ...summary }));
    }
  } catch (error) {
    logJobFailed("refresh-volume-counts", error);
  }
}

/**
 * The first half of the hourly Cron Trigger: the episodes that came out and the new volumes of manga are
 * announced, and then the webhook events that are due are delivered, the new ones included (ADR-029,
 * ADR-030, ADR-082). With the webhooks switched off it does not even open the database, so a
 * deployment without them costs nothing.
 *
 * Each announcement is one statement. They run first so what came out is delivered in this same run,
 * and a failure of one is logged and never stops the other or the delivery of what was already
 * waiting. The delivery keeps a time limit of its own (SAG-339).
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
 * The second half of the hourly Cron Trigger: the titles of the imports that wait are saved and
 * written to the library, inside each person's daily budget and the time limit of the run (see
 * `processImportBatch`). Without a provider there is nothing to ask for and the database stays
 * asleep.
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
 * What the hourly Cron Trigger runs: the delivery, then the imports. Neither throws, so the second
 * always runs. The delivery takes 3 minutes at most and the imports 8 (their own limits), inside
 * the 15 minutes of an invocation.
 */
export async function runHourlyJobs(): Promise<void> {
  await runOutboxJobs();
  await runImportJobs();
}

/**
 * The job a Cron Trigger runs, told apart by the string it fired with. Anything that is not one of
 * the other two runs the first one's jobs, as it did before there were more.
 */
export function jobsForCron(cron: string): () => Promise<void> {
  if (cron === tvmazeCron) return runTvmazeJobs;
  if (cron === hourlyCron) return runHourlyJobs;
  return runScheduledJobs;
}
