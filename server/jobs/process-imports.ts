import type { SqlExecutor } from "../db/clerk-sync";
import { lookupTitles, writeEntries, type KnownTitle } from "../db/import";
import {
  claimImportRows,
  finishImportRows,
  pauseUntilTomorrow,
  type ClaimedRow,
  type ClaimLimits,
  type QueueSkipReason,
} from "../db/import-queue";
import type { ProfileDb } from "../db/profile";
import { claimTitleFetch, refundTitleFetches } from "../db/title-budget";
import { entriesToWrite } from "../library/import";
import {
  importEntrySchema,
  keyOf,
  matchEntrySchema,
  type ImportEntry,
  type MatchEntry,
} from "../library/import-file";
import { importMedia } from "../media/import";
import { isRefusal, ProviderError } from "../providers/http";
import { matchProviderOf, type MediaProvider } from "../providers/types";
import { startRunTimer, type RunTimer } from "./run-timer";

type Db = ProfileDb & SqlExecutor;

type ImportBatchSummary = {
  taken: number;
  added: number;
  replaced: number;
  kept: number;
  skipped: number;
  retried: number;
  /** Rows given back with no try: no time left, or a provider our own pace or circuit stopped. */
  released: number;
  /** People whose budget of the day ran out in this run. */
  dayOver: number;
};

/**
 * The wall time of a run (SAG-331, ADR-090). The hourly Cron Trigger delivers the webhooks first (3
 * minutes at most) and both fit in the 15 minutes of a scheduled invocation; the lease of a claimed
 * row is 15 minutes too, so a run ends well before another one could take its rows. A title starts
 * only when its worst case still fits (`rowTimeMs`).
 */
export const importTimeLimitMs = 8 * 60_000;

/** The time of each step of a title (its lookup by name, its save), the client's retries included. */
const stepTimeoutMs = 20_000;

/**
 * Our own client had no place for a call (`rate_limited`: it waits a second for one, and the place
 * is shared with the searches of the same isolate). The job waits and asks again, this many times in
 * all, before it takes the provider as stopped: one busy second must not send the rest of an import
 * to the next hour.
 */
const placeTries = 3;
const placeWaitMs = 2_000;

/** The longest a title can take: the lookup by name, then the save, each with its waits for a place. */
const rowTimeMs = 2 * (stepTimeoutMs + (placeTries - 1) * placeWaitMs);

/**
 * Rows of one person worked and written together. A run goes around the people a group at a time,
 * so every person moves even when the time ends, and what a group did is written before the next
 * one starts: a run that dies loses one group at most.
 */
const groupSize = 25;

/**
 * A call that was never sent because the provider is failing (its circuit is open) or our own pace
 * had no place for it: the title was not asked for, so it is no try, and the next titles of that
 * provider would stop the same way. Each provider has its own circuit, so the others go on.
 */
const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const providerStopped = (error: unknown): error is ProviderError =>
  error instanceof ProviderError &&
  (error.kind === "circuit_open" || error.kind === "rate_limited");

/** What a run knows across its groups. */
type RunState = {
  db: Db;
  providers: readonly MediaProvider[];
  timer: RunTimer;
  sleep: (ms: number) => Promise<void>;
  /** The providers that stopped this run (`providerStopped`): their titles keep their place. */
  stopped: Set<string>;
  /** People whose day is over, or whose account is gone: the rest of their rows wait. */
  spent: Set<string>;
  dayOver: Set<string>;
  summary: ImportBatchSummary;
};

/**
 * Asks a provider for one step of a title, inside the time of a step. A call our client had no place
 * for is asked again after a pause; any other failure, and the last `rate_limited`, is the caller's.
 */
async function askInTurn<T>(
  state: RunState,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const signal = AbortSignal.timeout(stepTimeoutMs);
  for (let tries = 1; ; tries++) {
    try {
      return await call(signal);
    } catch (error) {
      const noPlace =
        error instanceof ProviderError && error.kind === "rate_limited";
      if (!noPlace || tries >= placeTries) throw error;
      await state.sleep(placeWaitMs);
    }
  }
}

/** What became of the rows of one group, written back in one statement. */
type GroupOutcome = {
  done: string[];
  skipped: { id: string; reason: QueueSkipReason }[];
  retry: string[];
  released: string[];
};

/**
 * One group of one person: each title is looked for and saved, one after another, and then the
 * entries are written and the rows resolved. Titles go one at a time, like in the other jobs, so a
 * run never asks a provider faster than the pace of its client.
 */
async function processGroup(
  state: RunState,
  userId: string,
  rows: ClaimedRow[],
): Promise<void> {
  const { db, providers, timer, stopped, summary } = state;
  // The rows of one person all come from one job, so they share its choices.
  const first = rows[0];
  if (!first) return;
  const outcome: GroupOutcome = {
    done: [],
    skipped: [],
    retry: [],
    released: [],
  };
  const { done, skipped, retry, released } = outcome;
  let counts: {
    jobId: string;
    added: number;
    replaced: number;
    kept: number;
  }[] = [];
  // Units of the budget to give back: titles whose provider did not answer or was never asked.
  let refunded = 0;
  let finishing = false;
  // Titles never asked for because the day of the person is over: they wait, and are no try.
  const held: string[] = [];
  // Rows found by name whose save has not been asked for yet: the unit their lookup took covers
  // that save. A row leaves the set once its save is asked for or is not needed; one that is still
  // in it when it goes back to the queue gets its unit back, because the next run looks the name up
  // again and would pay for it again.
  const paid = new Set<string>();

  /** Takes a unit of the person's day, or holds the row (and the rest of the person's) until tomorrow. */
  const takeUnit = async (rowId: string): Promise<boolean> => {
    if (!state.spent.has(userId)) {
      const claim = await claimTitleFetch(db, userId);
      if (claim === "ok") return true;
      state.spent.add(userId);
      if (claim === "limit") state.dayOver.add(userId);
    }
    held.push(rowId);
    return false;
  };

  /** Whether a title of this provider can still be asked for in this run. */
  const canAsk = (provider: string) =>
    !stopped.has(provider) && timer.left() >= rowTimeMs;

  const stop = (error: ProviderError) => {
    if (stopped.has(error.provider)) return;
    stopped.add(error.provider);
    console.log(
      JSON.stringify({
        event: "imports.provider_stopped",
        provider: error.provider,
        reason: error.kind,
      }),
    );
  };

  try {
    const entries: { row: ClaimedRow; entry: ImportEntry }[] = [];
    const toMatch: { row: ClaimedRow; entry: MatchEntry }[] = [];
    for (const row of rows) {
      // The entry was checked when it was stored; this is a guard against a row edited by hand.
      const parsed = importEntrySchema.safeParse(row.entry);
      if (parsed.success) {
        entries.push({ row, entry: parsed.data });
        continue;
      }
      const wanted = matchEntrySchema.safeParse(row.entry);
      if (wanted.success) toMatch.push({ row, entry: wanted.data });
      else skipped.push({ id: row.id, reason: "invalid" });
    }

    // Each title is looked for in the catalog of its kind (`matchProviderOf`); without that
    // provider, it has no source. A lookup is a call to a provider like a save is, so it takes a
    // unit of the day first (SAG-368: a file of invented names was a free search for each). The
    // unit is of the row, for its lookup and its save together: spent once the row is resolved
    // (saved, held already, or left out because the provider answered that), and given back when
    // the row goes back to the queue, where it would be looked up and charged again.
    for (const { row, entry } of toMatch) {
      const id = matchProviderOf[entry.match.kind];
      const matcher = providers.find((provider) => provider.id === id);
      if (!matcher?.matchByName) {
        skipped.push({ id: row.id, reason: "no_source" });
        continue;
      }
      if (!canAsk(id)) {
        released.push(row.id);
        continue;
      }
      if (!(await takeUnit(row.id))) continue;
      try {
        const found = await askInTurn(
          state,
          (signal) =>
            matcher.matchByName?.(entry.match, {
              locale: row.locale,
              signal,
            }) ?? Promise.resolve(null),
        );
        if (found) {
          paid.add(row.id);
          // The name and year stay on the object, unread: only the source matters from here on.
          entries.push({
            row,
            entry: { ...entry, source: { provider: id, id: found } },
          });
        } else {
          skipped.push({ id: row.id, reason: "no_source" });
        }
      } catch (error) {
        if (providerStopped(error)) {
          // Never sent: the unit goes back and the title keeps its tries.
          stop(error);
          refunded++;
          released.push(row.id);
        } else if (isRefusal(error)) {
          skipped.push({ id: row.id, reason: "not_found" });
        } else {
          // The provider did not answer: it used no quota, so the unit goes back.
          refunded++;
          retry.push(row.id);
        }
      }
    }

    // Two rows can name one title once the lookups are done (two seasons of a series): the first
    // goes on and the rest are duplicates, so the title is not fetched and charged twice.
    const named = new Set<string>();
    for (const item of entries.splice(0)) {
      const key = keyOf(item.entry.source);
      if (named.has(key)) {
        // Resolved: a name whose lookup was answered keeps its unit spent.
        paid.delete(item.row.id);
        skipped.push({ id: item.row.id, reason: "duplicate" });
      } else {
        named.add(key);
        entries.push(item);
      }
    }

    const known = await lookupTitles(
      db,
      userId,
      entries.map(({ entry }) => entry.source),
    );
    const ready: { row: ClaimedRow; entry: ImportEntry; title: KnownTitle }[] =
      [];
    const saved: { row: ClaimedRow; entry: ImportEntry }[] = [];
    for (const item of entries) {
      const { provider, id } = item.entry.source;
      const title = known.get(keyOf(item.entry.source));
      // A title found by name has its unit already. Its save goes on even when the day ended
      // meanwhile.
      const prepaid = paid.delete(item.row.id);
      if (title) {
        ready.push({ ...item, title });
        continue;
      }
      if (!providers.some((candidate) => candidate.id === provider)) {
        skipped.push({ id: item.row.id, reason: "unsupported_provider" });
        continue;
      }
      // The day is over (or the account is gone): this title and the rest of the person's wait.
      if (!prepaid && state.spent.has(userId)) {
        held.push(item.row.id);
        continue;
      }
      if (!canAsk(provider)) {
        // Found by name and never asked for: its unit goes back with it.
        if (prepaid) refunded++;
        released.push(item.row.id);
        continue;
      }
      if (!prepaid && !(await takeUnit(item.row.id))) continue;
      // The unit is settled right here, whatever the provider does: spent when it answered, given
      // back when it did not, so a failure later in the group leaves no unit taken for nothing.
      try {
        const media = await askInTurn(state, (signal) =>
          importMedia({ db, providers }, provider, id, item.row.locale, signal),
        );
        if (media) saved.push(item);
        else skipped.push({ id: item.row.id, reason: "not_found" });
      } catch (error) {
        if (providerStopped(error)) {
          // Never sent: the unit goes back and the title keeps its tries.
          stop(error);
          refunded++;
          released.push(item.row.id);
        } else if (isRefusal(error)) {
          // The provider refused the request: asking again would get the same answer. It answered,
          // like for a title it does not know, so the unit stays spent.
          skipped.push({ id: item.row.id, reason: "not_found" });
        } else {
          // The provider did not answer: it used no quota, so the unit goes back.
          refunded++;
          retry.push(item.row.id);
        }
      }
    }
    if (saved.length > 0) {
      const found = await lookupTitles(
        db,
        userId,
        saved.map(({ entry }) => entry.source),
      );
      for (const item of saved) {
        const title = found.get(keyOf(item.entry.source));
        if (title) ready.push({ ...item, title });
        // The provider answered and saved it, but not as the id of the file: asking again would
        // spend the budget again for the same answer.
        else skipped.push({ id: item.row.id, reason: "not_found" });
      }
    }
    if (refunded > 0) {
      const units = refunded;
      refunded = 0;
      await refundTitleFetches(db, userId, units);
    }

    const { rows: toWrite, duplicates } = entriesToWrite(
      ready,
      first.keepVisibility,
    );
    const duplicated = new Set(duplicates);
    // In the order of `toWrite`: the entries that are not duplicates.
    const writable = ready.filter((item) => !duplicated.has(item.entry));
    const written = { added: 0, replaced: 0 };
    const unwritten = new Set<string>();
    try {
      const all = await writeEntries(db, userId, toWrite, first.replace);
      written.added = all.added;
      written.replaced = all.replaced;
    } catch (error) {
      // One entry the database refuses fails the statement of the whole group. Each is written on
      // its own, so only the one that fails counts a try and the others are not lost with it.
      console.log(
        JSON.stringify({
          event: "imports.write_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      for (const [index, item] of writable.entries()) {
        const one = toWrite[index];
        if (!one) continue;
        try {
          const result = await writeEntries(db, userId, [one], first.replace);
          written.added += result.added;
          written.replaced += result.replaced;
        } catch {
          unwritten.add(item.row.id);
          retry.push(item.row.id);
        }
      }
    }
    // Only after the write: a row whose write failed must stay and count a try.
    for (const item of ready) {
      if (unwritten.has(item.row.id)) continue;
      if (duplicated.has(item.entry)) {
        skipped.push({ id: item.row.id, reason: "duplicate" });
      } else {
        done.push(item.row.id);
      }
    }
    const kept =
      toWrite.length - unwritten.size - written.added - written.replaced;
    counts = [
      {
        jobId: first.jobId,
        added: written.added,
        replaced: written.replaced,
        kept,
      },
    ];
    finishing = true;
    await finishImportRows(db, { ...outcome, counts });
    summary.added += written.added;
    summary.replaced += written.replaced;
    summary.kept += kept;
  } catch (error) {
    // One group's failure must not hold back the others, and the rows must count a try, or a
    // row that always throws would be taken again for ever.
    console.log(
      JSON.stringify({
        event: "imports.person_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
    // The write of the result itself failed: whether it was applied is not known, so nothing is
    // written again. The rows wait for their lease and the next run finds their titles saved.
    if (finishing) return;
    // Found by name, and the group failed before their save was asked for: they are tried again,
    // name first, so their units go back.
    refunded += paid.size;
    if (refunded > 0) {
      try {
        await refundTitleFetches(db, userId, refunded);
      } catch {
        // The units stay spent; the rows are tried again anyway.
      }
    }
    const settled = new Set([
      ...done,
      ...skipped.map((item) => item.id),
      ...retry,
      ...released,
      ...held,
    ]);
    for (const row of rows) {
      if (!settled.has(row.id)) retry.push(row.id);
    }
    try {
      await finishImportRows(db, { done, skipped, retry, released, counts });
    } catch {
      // The rows wait for their lease.
      return;
    }
  }
  summary.skipped += skipped.length;
  summary.retried += retry.length;
  summary.released += released.length;
}

/**
 * The scheduled job of the import queue (SAG-241, ADR-047; its size and pace since SAG-331,
 * ADR-090). It takes the titles that wait (at most 300, shared between at most 6 people), saves
 * each one through the provider inside the person's budget of new titles (the same 300 a day as
 * `/media/open`, ADR-035), and writes the entries to the library. It runs once an hour, after the
 * delivery of the webhooks, and keeps a time limit of its own (`importTimeLimitMs`): the titles it
 * did not reach go back to the queue at once, with no try counted. A full run is about 1,500
 * subrequests of the 10,000 of Workers Paid (ADR-088).
 *
 * An entry that has a name but no id (SAG-243, ADR-072) is looked for first (`matchByName`) in the
 * catalog of its kind, for one unit of the same budget (SAG-368), and then goes on like any other
 * with no second unit. One that fits no title (or two) is listed as
 * having no catalog id; a provider that does not answer is a try, like for a title.
 *
 * A title we hold already (another person saved it meanwhile) costs no budget. A title the provider
 * does not know is listed as not found, and so is one whose lookup or save it refuses (`isRefusal`,
 * SAG-301): the same request would be refused again. When the provider does not answer, the unit is
 * given back and the title waits for the next run; after 3 tries it is listed as failed, so nothing waits
 * forever. A call our own client did not send (its pace, or its circuit) is no try: the title and
 * the rest of that provider's go back to the queue. When the day's budget is spent, the rest of
 * that person waits until the next UTC day.
 */
export async function processImportBatch(
  deps: {
    db: Db;
    providers: readonly MediaProvider[];
  },
  options: {
    /** Smaller numbers for a test; a run takes `claimLimits`. */
    limits?: ClaimLimits;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<ImportBatchSummary> {
  const { db, providers } = deps;
  const { limits, now = Date.now, sleep = defaultSleep } = options;
  const summary: ImportBatchSummary = {
    taken: 0,
    added: 0,
    replaced: 0,
    kept: 0,
    skipped: 0,
    retried: 0,
    released: 0,
    dayOver: 0,
  };
  const timer = startRunTimer(importTimeLimitMs, now);
  const claimed = await claimImportRows(db, limits);
  summary.taken = claimed.length;
  if (claimed.length === 0) return summary;

  const byPerson = new Map<string, ClaimedRow[]>();
  for (const row of claimed) {
    byPerson.set(row.userId, [...(byPerson.get(row.userId) ?? []), row]);
  }

  const state: RunState = {
    db,
    providers,
    timer,
    sleep,
    stopped: new Set(),
    spent: new Set(),
    dayOver: new Set(),
    summary,
  };

  // Around the people, a group each time, so a run that ends early moved everybody.
  const unreached: string[] = [];
  let timeLogged = false;
  const most = Math.max(...[...byPerson.values()].map((rows) => rows.length));
  for (let start = 0; start < most; start += groupSize) {
    for (const [userId, rows] of byPerson) {
      const group = rows.slice(start, start + groupSize);
      if (group.length === 0) continue;
      // The day of this person is over: `pauseUntilTomorrow` holds the rest of their rows.
      if (state.spent.has(userId)) continue;
      if (timer.left() < rowTimeMs) {
        if (!timeLogged) {
          console.log(
            JSON.stringify({ event: "imports.time", left: timer.left() }),
          );
          timeLogged = true;
        }
        unreached.push(...group.map((row) => row.id));
        continue;
      }
      await processGroup(state, userId, group);
    }
  }

  if (unreached.length > 0) {
    await finishImportRows(db, {
      done: [],
      skipped: [],
      retry: [],
      released: unreached,
      counts: [],
    });
    summary.released += unreached.length;
  }
  await pauseUntilTomorrow(db, [...state.dayOver]);
  summary.dayOver = state.dayOver.size;
  return summary;
}
