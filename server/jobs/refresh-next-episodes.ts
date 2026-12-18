import type { SqlExecutor } from "../db/clerk-sync";
import {
  findShowsToCheck,
  postponeShows,
  saveNextEpisodes,
  type NextEpisodeToSave,
  type ShowToCheck,
} from "../db/next-episodes";
import { ProviderError } from "../providers/http";
import { tvmazeCallMs, type TvmazeClient } from "../providers/tvmaze";
import { nextCheckAt } from "../providers/tvmaze/map";
import { logLookupFailure } from "./lookup-failure";
import { startRunTimer } from "./run-timer";

/**
 * Shows asked about in one run (SAG-90, ADR-027): 400 a day. It was 20 while a run had the 50
 * subrequests of Workers Free; Workers Paid gives 10,000 (ADR-088, SAG-339). TVmaze allows 20 calls
 * in 10 seconds and the client keeps to 2 a second, so a full run is about 50 seconds of waiting,
 * which costs no CPU.
 */
export const showsPerRun = 100;

/**
 * The wall time of a run (SAG-339). The clean-ups and the manga volumes share the second Cron Trigger
 * and its 15 minutes, so this job keeps to 3. A show starts only while its timeout is still left.
 */
export const tvmazeTimeLimitMs = 3 * 60_000;

/** A show that could not be answered about waits a day before it is tried again. */
const retryAfterMs = 24 * 60 * 60 * 1000;

/** As long as a call with its retry (`tvmazeCallMs`), so a provider that hangs opens the circuit. */
export const showTimeoutMs = tvmazeCallMs;

type NextEpisodeSummary = {
  found: number;
  saved: number;
  withNext: number;
  failed: number;
  /** TVmaze said to slow down (a 429, or the circuit was open): the rest waits for the next run. */
  stopped: boolean;
};

/** A 429 and an open circuit say TVmaze is asking us to stop; asking again could get us banned. */
const asksToStop = (error: unknown) =>
  error instanceof ProviderError &&
  (error.kind === "circuit_open" ||
    error.kind === "rate_limited" ||
    error.status === 429);

/**
 * Asks TVmaze for the next episode of the series that are due (`findShowsToCheck`) and saves the
 * answers in one statement. A show TVmaze does not know is saved as ended and asked about in three
 * months. A show that fails for any other reason waits a day, keeps what we knew and leaves a
 * `tvmaze.failed` line with the reason (SAG-348); one that is answered with a 429 stops the run, and
 * nothing is changed for the shows not yet asked.
 */
export async function refreshNextEpisodes(
  deps: { db: SqlExecutor; tvmaze: TvmazeClient },
  limit: number = showsPerRun,
  now: () => Date = () => new Date(),
): Promise<NextEpisodeSummary> {
  const summary: NextEpisodeSummary = {
    found: 0,
    saved: 0,
    withNext: 0,
    failed: 0,
    stopped: false,
  };
  const shows = await findShowsToCheck(deps.db, limit);
  summary.found = shows.length;
  const timer = startRunTimer(tvmazeTimeLimitMs, () => now().getTime());

  const answers: NextEpisodeToSave[] = [];
  const failed: ShowToCheck[] = [];
  for (const show of shows) {
    // A show not asked keeps what we knew and its turn: it comes first in the next run.
    if (timer.left() < showTimeoutMs) {
      console.log(JSON.stringify({ event: "tvmaze.time", left: timer.left() }));
      break;
    }
    try {
      const answer = await deps.tvmaze.getShow(show.tvmazeId, {
        signal: AbortSignal.timeout(showTimeoutMs),
      });
      answers.push({
        mediaId: show.mediaId,
        tvmazeId: show.tvmazeId,
        showStatus: answer?.status ?? null,
        airDate: answer?.next?.airDate ?? null,
        airStamp: answer?.next?.airStamp ?? null,
        season: answer?.next?.season ?? null,
        number: answer?.next?.number ?? null,
        episodeName: answer?.next?.name ?? null,
        nextCheckAt: nextCheckAt(now(), answer),
      });
    } catch (error) {
      if (asksToStop(error)) {
        summary.stopped = true;
        break;
      }
      failed.push(show);
      logLookupFailure("tvmaze.failed", show.tvmazeId, error);
    }
  }

  await saveNextEpisodes(deps.db, answers);
  await postponeShows(
    deps.db,
    failed,
    new Date(now().getTime() + retryAfterMs),
  );
  summary.saved = answers.length;
  summary.withNext = answers.filter((answer) => answer.airDate).length;
  summary.failed = failed.length;
  return summary;
}
