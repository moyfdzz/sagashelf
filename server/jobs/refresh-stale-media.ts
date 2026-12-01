import type { SqlExecutor } from "../db/clerk-sync";
import {
  findMediaToRefresh,
  markRefreshAttempt,
  removeProviderData,
  saveMedia,
  saveParts,
} from "../db/media-store";
import {
  countOutgoingCalls,
  isRefusal,
  ProviderError,
} from "../providers/http";
import type { Locale, MediaProvider } from "../providers/types";

/**
 * Titles asked about in one run. Workers Free allows 50 subrequests per invocation (ADR-001) and
 * a title costs at most 2 provider calls for the details, 2 saves, 2 or 3 for the seasons, 1 to
 * save them and 1 to note a failure: about 8, so 5 titles and the list query stay near 41.
 */
export const refreshBatchSize = 5;

/**
 * The share of the 50 subrequests of the first Cron Trigger that this job may spend: the rest is for
 * the Wikidata job (4), the sagas sync (4), the drafts (1) that run after it and the write of the count of the provider calls (1, SAG-26, ADR-052). A provider call
 * that is retried spends one more, so the count is read from the clients, not guessed (SAG-182).
 * Before each title the job asks whether one more title (`titleCost`: about 7 with no retry, 12
 * allowing for some) still fits; if not it stops and the title waits for the next run. The check
 * is made before a title, not inside it, so a title whose calls are all retried can still pass the
 * budget a little. Priority of the first trigger: this refresh, then
 * Wikidata, then the sagas sync, then the drafts.
 */
export const refreshSubrequestBudget = 40;
const titleCost = 12;

/** The two languages of the app. `en` goes first so the title column ends in Spanish, the default. */
const locales: readonly Locale[] = ["en", "es"];

const titleTimeoutMs = 20_000;

export type RefreshSummary = {
  found: number;
  refreshed: number;
  failed: number;
};

const logFailure = (
  event: string,
  provider: string,
  {
    error,
    status,
    ...details
  }: { error?: unknown; status?: number; [field: string]: unknown } = {},
) =>
  console.log(
    JSON.stringify({
      event,
      provider,
      ...details,
      ...(error === undefined
        ? {}
        : { error: error instanceof Error ? error.name : "unknown" }),
      // The status of a refusal (SAG-302), so a log line tells a 400 from a 422 and a removal
      // after a refusal from one after a "not found".
      ...(status === undefined ? {} : { status }),
    }),
  );

/**
 * Refreshes the titles that are about to pass the 6 months TMDB lets us keep (ADR-016), and
 * fills the language a title was never asked for. Each title is asked for in both languages,
 * and a provider that fails in either leaves it as it was. `saveMedia` keeps what it holds when the
 * provider sends nothing (a null original title never erases one). A request the provider refuses
 * counts like a title it does not know (SAG-302). A title known in one language only is saved in
 * that one (SAG-303; after a refusal, only past 180 days). One title that fails does not stop the
 * rest.
 */
export async function refreshStaleMedia(
  deps: { db: SqlExecutor; providers: readonly MediaProvider[] },
  limit: number = refreshBatchSize,
  budget: number = refreshSubrequestBudget,
): Promise<RefreshSummary> {
  const summary: RefreshSummary = { found: 0, refreshed: 0, failed: 0 };
  // A deployment with no provider secret has nothing to ask, so it does not wake the database.
  if (deps.providers.length === 0) return summary;

  const rows = await findMediaToRefresh(
    deps.db,
    limit,
    deps.providers.map((provider) => provider.id),
  );
  summary.found = rows.length;

  const startedAt = countOutgoingCalls();
  // The list query, then the statements this loop runs.
  let statements = 1;
  const spent = () => countOutgoingCalls() - startedAt + statements;

  for (const row of rows) {
    if (spent() + titleCost > budget) {
      console.log(
        JSON.stringify({ event: "media.refresh_budget", spent: spent() }),
      );
      break;
    }
    const source = deps.providers.find(
      (candidate) => candidate.id === row.provider,
    );
    if (!source) continue;

    try {
      const signal = AbortSignal.timeout(titleTimeoutMs);
      const answers = await Promise.allSettled(
        locales.map((locale) =>
          source.getById(row.externalId, { locale, signal }),
        ),
      );
      // A request the provider refuses (a 400, a 422: `isRefusal`) would be refused again, so it
      // counts like "not known" (SAG-302). Any other failure (our key, a busy or broken provider)
      // fails the title as before and waits its turn.
      const failure = answers.find(
        (answer) => answer.status === "rejected" && !isRefusal(answer.reason),
      );
      if (failure?.status === "rejected") throw failure.reason;
      const refusal = answers.find((answer) => answer.status === "rejected");
      const refusedStatus =
        refusal?.status === "rejected" &&
        refusal.reason instanceof ProviderError
          ? refusal.reason.status
          : undefined;
      const media = answers.map((answer) =>
        answer.status === "fulfilled" ? answer.value : null,
      );
      const reason = refusal ? "refused" : "missing";
      const gone = media.every((item) => item === null);
      // The provider does not know the title (or refuses it) in either language. A miss in one
      // language only is not proof that it is gone: the other is saved below (SAG-303), but after a
      // refusal only past the 180 days, since a fault of our own request in one language would
      // otherwise empty the synopsis of every title it reaches (SAG-302).
      if (gone || (refusal && !row.expired)) {
        statements += 1;
        // A 400 or 422 can also come from a fault of our own request, so a refusal removes only
        // data already past the 180 days TMDB allows; a "not found" does from 150 (SAG-302).
        const due = refusal ? row.expired : row.stale;
        // TMDB no longer has it, or refuses it, and the 6 months it allows are about to end (or
        // are over): what it sent is removed and the row stays for the libraries that hold it
        // (SAG-180, ADR-016). Otherwise it is tried again after a day, not on every run. A title
        // refused in one language only comes here only before the 180 days, so it is never due.
        const remove = row.provider === "tmdb" && due;
        try {
          await (remove ? removeProviderData : markRefreshAttempt)(
            deps.db,
            row.mediaId,
          );
          logFailure(
            `media.refresh_${remove ? "removed" : reason}`,
            row.provider,
            { status: refusedStatus },
          );
        } catch (error) {
          // The provider did answer: the write failed. It is caught here, not by the outer
          // `catch`, so the line names what happened and every write is counted (SAG-304). A failed
          // removal still notes the try (SAG-180), so a title whose removal keeps failing waits a
          // day instead of taking a place in every run; a failed note is not tried twice.
          // `noted` says whether that note was saved, so a line tells a title that waits a day from
          // one that comes back in the next run.
          let noted: boolean | undefined;
          if (remove) {
            statements += 1;
            noted = await markRefreshAttempt(deps.db, row.mediaId).then(
              () => true,
              () => false,
            );
          }
          logFailure("media.refresh_write_failed", row.provider, {
            attempted: remove ? "remove" : "note",
            reason,
            ...(noted === undefined ? {} : { noted }),
            error,
            status: refusedStatus,
          });
        }
        summary.failed += 1;
        continue;
      }

      // A title that answers in one language only (the other not known or refused) is saved in that
      // one and marked fresh, so it is not asked again every day and never left stale (SAG-303). The
      // language that did not answer keeps its name; for TMDB its synopsis is emptied, since it
      // could not be refreshed and TMDB lets us keep it 6 months only (ADR-016).
      const missing = locales.find((_, index) => media[index] === null);
      const last = media.reduce(
        (found, item, index) => (item ? index : found),
        -1,
      );
      let id = row.mediaId;
      for (const [index, item] of media.entries()) {
        if (!item) continue;
        statements += 1;
        // Only the last language saved marks the title as fresh: a run that stops between the two
        // leaves it due again, not half saved and looking fresh.
        id = await saveMedia(
          deps.db,
          item,
          locales[index],
          index === last,
          row.provider === "tmdb" ? missing : undefined,
        );
      }
      if (missing) {
        logFailure("media.refresh_one_language", row.provider, {
          missing,
          reason,
          status: refusedStatus,
        });
      }
      if (source.capabilities.parts) {
        try {
          statements += 1;
          await saveParts(
            deps.db,
            id,
            await source.getParts(row.externalId, { signal }),
          );
        } catch {
          // The title is useful without its seasons; the next refresh tries again.
        }
      }
      summary.refreshed += 1;
    } catch (error) {
      logFailure("media.refresh_failed", row.provider, { error });
      summary.failed += 1;
      statements += 1;
      await markRefreshAttempt(deps.db, row.mediaId).catch(() => undefined);
    }
  }
  return summary;
}
