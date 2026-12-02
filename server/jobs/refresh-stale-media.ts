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
import type {
  Locale,
  MediaProvider,
  NormalizedMedia,
} from "../providers/types";

/**
 * Titles read for one run; the budget below decides how many are asked about. Workers Free allows
 * 50 subrequests per invocation (ADR-001). A TMDB title costs 1 request for the details (2 when the
 * answer lacks the other language, SAG-307), 1 save (2), 2 or 3 for the seasons of a series and 1
 * to save them: 3 for a movie and 5 for a series, so a run asks about up to 9 movies or 5 series
 * (counted by the test of the budget). Reading more rows than fit costs nothing: it is one query,
 * and a title left out waits for the next run.
 */
export const refreshBatchSize = 10;

/**
 * The share of the 50 subrequests of the first Cron Trigger that this job may spend: the rest is for
 * the Wikidata job (4), the sagas sync (4), the drafts (1) that run after it and the write of the count of the provider calls (1, SAG-26, ADR-052). A provider call
 * that is retried spends one more, so the count is read from the clients, not guessed (SAG-182).
 * Before each title the job asks whether one more title still fits; if not it stops and the title
 * waits for the next run. `titleCost` is the worst title of up to 20 seasons: 2 requests for the
 * details and 2 for the seasons, each tried 3 times (12), 2 saves and 1 save of the seasons, so a
 * run never passes the budget (SAG-307). A title is usually 3 to 5. The check is made before a
 * title, not inside it, so only a series of more than 20 seasons whose calls are all retried can
 * pass the budget, by 3 for each 20 seasons more. Priority of the first trigger: this refresh, then
 * Wikidata, then the sagas sync, then the drafts.
 */
export const refreshSubrequestBudget = 40;
const titleCost = 15;

/** The two languages of the app. `en` goes first so the title column ends in Spanish, the default. */
const locales: readonly Locale[] = ["en", "es"];

/** The language asked first of a provider that answers both: the default of the site. */
const firstLocale: Locale = "es";

/** The time of each step of a title (its details in a language, its seasons), retries included. */
const requestTimeoutMs = 20_000;

type Answer = PromiseSettledResult<NormalizedMedia | null>;

const settle = (promise: Promise<NormalizedMedia | null>): Promise<Answer> =>
  promise.then(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason }),
  );

/**
 * Whether an answer carries a language as fully as asking in it would: its name and what its
 * synopsis is (a text, or "none there"). Without either, the title would still be "not asked"
 * there, and the job would pick it every day.
 */
const carries = (media: NormalizedMedia, locale: Locale) =>
  Boolean(media.titles?.[locale]) &&
  (media.synopsis[locale] !== undefined ||
    (media.noSynopsisIn?.includes(locale) ?? false));

/**
 * Asks the provider about a title in the languages of the site. A provider whose answer carries
 * both (TMDB, SAG-307) is asked in Spanish, and in English only when that answer lacks it, could not
 * be read or was refused, so a title costs one request, not two. A failure that is not a refusal
 * stops there: the title fails either way, and so does a title it does not know, since TMDB's 404 by
 * id does not depend on the language (SAG-309). Any other provider is asked in both at once, as
 * before. A language left out was not asked.
 */
async function askLanguages(
  source: MediaProvider,
  externalId: string,
): Promise<Partial<Record<Locale, Answer>>> {
  // Each request has its own time: the two of TMDB go one after the other.
  const ask = (locale: Locale) =>
    settle(
      source.getById(externalId, {
        locale,
        signal: AbortSignal.timeout(requestTimeoutMs),
      }),
    );
  if (!source.capabilities.bothLanguagesById) {
    const answers = await Promise.all(locales.map(ask));
    return Object.fromEntries(
      locales.map((locale, index) => [locale, answers[index]]),
    );
  }
  const first = await ask(firstLocale);
  const other = locales.find((locale) => locale !== firstLocale) ?? "en";
  if (first.status === "rejected" && !isRefusal(first.reason)) {
    return { [firstLocale]: first };
  }
  if (
    first.status === "fulfilled" &&
    (!first.value || carries(first.value, other))
  ) {
    return { [firstLocale]: first };
  }
  return { [firstLocale]: first, [other]: await ask(other) };
}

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
 * fills the language a title was never asked for. Each title is asked for in both languages (TMDB
 * once, since its answer carries both, SAG-307), and a provider that fails in either leaves it as
 * it was. `saveMedia` keeps what it holds when the
 * provider sends nothing (a null original title never erases one). A request the provider refuses
 * counts like a title it does not know (SAG-302). A title known in one language only is saved in
 * that one (SAG-303; after a refusal, only past 180 days, unless TMDB's answer in the other
 * language carried the refused one, SAG-309). A Spanish 404 of TMDB is a title gone (SAG-309). One
 * title that fails does not stop the rest.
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
      const answers = await askLanguages(source, row.externalId);
      const asked = locales.flatMap((locale) => {
        const answer = answers[locale];
        return answer ? [answer] : [];
      });
      // A request the provider refuses (a 400, a 422: `isRefusal`) would be refused again, so it
      // counts like "not known" (SAG-302). Any other failure (our key, a busy or broken provider)
      // fails the title as before and waits its turn.
      const failure = asked.find(
        (answer) => answer.status === "rejected" && !isRefusal(answer.reason),
      );
      if (failure?.status === "rejected") throw failure.reason;
      const refusal = asked.find((answer) => answer.status === "rejected");
      const refusedStatus =
        refusal?.status === "rejected" &&
        refusal.reason instanceof ProviderError
          ? refusal.reason.status
          : undefined;
      // Null is a language asked that brought nothing; a language not asked, because the answer in
      // the other one carried it (SAG-307), has no answer at all.
      const media = locales.map((locale) => {
        const answer = answers[locale];
        if (!answer) return undefined;
        return answer.status === "fulfilled" ? answer.value : null;
      });
      const reason = refusal ? "refused" : "missing";
      const gone = media.every((item) => !item);
      // Every refused language came, name and synopsis, in TMDB's answer in the other one (SAG-309).
      const carried =
        source.capabilities.bothLanguagesById === true &&
        locales.every(
          (locale) =>
            answers[locale]?.status !== "rejected" ||
            media.some((item) => item && carries(item, locale)),
        );
      // The provider does not know the title (or refuses it) in either language. A miss in one
      // language only is not proof that it is gone: the other is saved below (SAG-303), but after a
      // refusal only past the 180 days, since a fault of our own request in one language would
      // otherwise empty the synopsis of every title it reaches (SAG-302). A refused language that
      // the other answer carries empties nothing, so it is saved at once (SAG-309).
      if (gone || (refusal && !carried && !row.expired)) {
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
      // language that did not answer keeps its name. For TMDB its synopsis is emptied, since it
      // could not be refreshed and TMDB lets us keep it 6 months only (ADR-016), unless the answer
      // in the other language brought it in its translations: that text is fresh (SAG-307).
      const missing = locales.find((_, index) => media[index] === null);
      const forget =
        row.provider === "tmdb" &&
        missing &&
        !media.some((item) => item?.synopsis[missing] !== undefined)
          ? missing
          : undefined;
      const last = media.reduce(
        (found: number, item, index) => (item ? index : found),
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
          forget,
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
            await source.getParts(row.externalId, {
              signal: AbortSignal.timeout(requestTimeoutMs),
            }),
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
