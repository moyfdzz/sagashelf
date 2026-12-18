import type { SqlExecutor } from "../db/clerk-sync";
import {
  findSeriesToCheck,
  followedRecheckDays,
  saveVolumeCounts,
  type SeriesToCheck,
  type VolumeCountToSave,
} from "../db/volume-counts";
import { ProviderError } from "../providers/http";
import {
  mangaupdatesCallMs,
  type MangaupdatesClient,
} from "../providers/mangaupdates";
import { logLookupFailure } from "./lookup-failure";
import { startRunTimer } from "./run-timer";

/**
 * Series asked about in one run (SAG-327, ADR-080): 200 a day, so 1,400 series followed with their
 * alerts on (asked weekly) fit. It was 8, and fewer when TVmaze spent more, while the second Cron
 * Trigger had the 50 subrequests of Workers Free; Workers Paid gives 10,000 (ADR-088). The owner
 * chose 50 (SAG-339, 2026-12-16): MangaUpdates blocks clients that ask too often without notice, and
 * at 1 a second this is one address asking about 200 times a day. Ask the owner before going higher.
 */
export const seriesPerRun = 50;

/**
 * The wall time of a run (SAG-339): the job runs after the clean-ups and TVmaze in the same 15
 * minutes, so it keeps to 3. A series starts only while its timeout is still left.
 */
export const volumesTimeLimitMs = 3 * 60_000;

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

/** As long as a call with its retry (`mangaupdatesCallMs`), so a provider that hangs opens the circuit. */
export const seriesTimeoutMs = mangaupdatesCallMs;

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
 * about in a month. One that fails for any other reason keeps what we knew, waits a day and leaves a
 * `volumes.failed` line with the reason (SAG-348); a 429 stops the run, and the series not yet asked
 * are left as they were.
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
  const timer = startRunTimer(volumesTimeLimitMs, () => now().getTime());

  const rows: VolumeCountToSave[] = [];
  for (const series of due) {
    // A series not asked keeps what we knew and its turn: it comes first in the next run.
    if (timer.left() < seriesTimeoutMs) {
      console.log(
        JSON.stringify({ event: "volumes.time", left: timer.left() }),
      );
      break;
    }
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
      logLookupFailure("volumes.failed", series.seriesId, error);
    }
  }

  await saveVolumeCounts(deps.db, rows);
  return summary;
}
