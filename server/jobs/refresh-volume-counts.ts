import type { SqlExecutor } from "../db/clerk-sync";
import {
  findSeriesToCheck,
  followedRecheckDays,
  saveVolumeCounts,
  type SeriesToCheck,
  type VolumeCountToSave,
} from "../db/volume-counts";
import { ProviderError } from "../providers/http";
import type { MangaupdatesClient } from "../providers/mangaupdates";

/**
 * Series asked about in one run (SAG-327, ADR-080). The job runs in the second Cron Trigger, which
 * used 30 of its 50 subrequests: the list, one call per series and one save come to 10 more, 40
 * (fewer when the jobs before it spent more: `seriesWithinBudget`).
 * Every six hours that is 32 series a day, and a series still coming out is asked once a month.
 */
export const seriesPerRun = 8;

/**
 * The subrequests of the second Cron Trigger (ADR-001), less the count of the provider calls it
 * writes at its end (ADR-052).
 */
const secondTriggerBudget = 49;

/** The list and the save of this job. */
const jobStatements = 2;

/**
 * How many series fit in what the jobs before this one spent (`spent`, statements and calls). A
 * series costs one call, since the client does not retry. On a bad day TVmaze's retries can take
 * 43 of the 50 (SAG-327's review), and then no series is asked.
 */
export const seriesWithinBudget = (spent: number): number =>
  Math.max(
    0,
    Math.min(seriesPerRun, secondTriggerBudget - spent - jobStatements),
  );

const dayMs = 24 * 60 * 60 * 1000;

/**
 * A series that answered (or that MangaUpdates does not know) is asked again in a month, or in
 * `followedRecheckDays` while somebody reads it with its alerts on, so a new volume is told within
 * a week (SAG-103, ADR-082).
 */
const recheckAfter = (
  series: SeriesToCheck,
  volumeCount: number | null,
): number =>
  (series.followed && volumeCount !== null ? followedRecheckDays : 30) * dayMs;

/** A series that could not be answered about waits a day before it is tried again. */
const retryAfterMs = dayMs;

const seriesTimeoutMs = 15_000;

type VolumeCountSummary = {
  found: number;
  counted: number;
  noCount: number;
  failed: number;
  /** MangaUpdates said to slow down (a 429, or the circuit was open): the rest waits for the next run. */
  stopped: boolean;
};

/** A 429 and an open circuit say MangaUpdates is asking us to stop; insisting got apps banned. */
const asksToStop = (error: unknown) =>
  error instanceof ProviderError &&
  (error.kind === "circuit_open" ||
    error.kind === "rate_limited" ||
    error.status === 429);

/**
 * Asks MangaUpdates for the number of volumes of the manga that are due (`findSeriesToCheck`) and
 * saves the answers in one statement. A series it does not know is saved with no count and asked
 * about in a month. One that fails for any other reason keeps what we knew and waits a day; a 429
 * stops the run, and the series not yet asked are left as they were.
 */
export async function refreshVolumeCounts(
  deps: { db: SqlExecutor; mangaupdates: MangaupdatesClient },
  limit: number = seriesPerRun,
  now: () => Date = () => new Date(),
): Promise<VolumeCountSummary> {
  const summary: VolumeCountSummary = {
    found: 0,
    counted: 0,
    noCount: 0,
    failed: 0,
    stopped: false,
  };
  const due = await findSeriesToCheck(deps.db, limit);
  summary.found = due.length;

  const rows: VolumeCountToSave[] = [];
  for (const series of due) {
    try {
      const answer = await deps.mangaupdates.getSeries(series.seriesId, {
        signal: AbortSignal.timeout(seriesTimeoutMs),
      });
      rows.push({
        ...series,
        answered: true,
        volumeCount: answer?.volumeCount ?? null,
        final: answer?.final ?? false,
        nextCheckAt: new Date(
          now().getTime() + recheckAfter(series, answer?.volumeCount ?? null),
        ),
      });
      if (answer?.volumeCount) summary.counted += 1;
      else summary.noCount += 1;
    } catch (error) {
      if (asksToStop(error)) {
        summary.stopped = true;
        break;
      }
      rows.push({
        ...series,
        answered: false,
        volumeCount: null,
        final: false,
        nextCheckAt: new Date(now().getTime() + retryAfterMs),
      });
      summary.failed += 1;
    }
  }

  await saveVolumeCounts(deps.db, rows);
  return summary;
}
