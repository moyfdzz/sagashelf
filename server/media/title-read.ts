import type { SqlExecutor } from "../db/clerk-sync";
import { getEntry } from "../db/library";
import { listsForTitle } from "../db/list-items";
import { getMediaDetail, type MediaDetail } from "../db/media-detail";
import { getNextEpisode } from "../db/next-episodes";
import type { ProfileDb } from "../db/profile";
import { getSagasOfMedia } from "../db/sagas";
import { getRelatedFormats, type RelatedFormat } from "../db/wikidata-store";
import type { Locale, MediaProvider } from "../providers/types";
import { titleReviews } from "../reviews/title-reviews";
import { importMedia, isMissingLanguage, isStale } from "./import";

/**
 * What the page of a title reads that is the same for every person who may see the title: the title
 * itself, what Wikidata relates to it, its sagas and its next episode. What a signed-in person did
 * with the title and the reviews are read apart.
 */
export type TitleRead = {
  detail: MediaDetail;
  related: RelatedFormat[];
  sagas: Awaited<ReturnType<typeof getSagasOfMedia>>;
  nextEpisode: Awaited<ReturnType<typeof getNextEpisode>>;
  /**
   * False when a later read would say more: a part could not be read and shows empty, or the title
   * is old and its refresh has just started. Such an answer is shown, never kept (SAG-355).
   */
  final: boolean;
};

export type TitleReadDeps = {
  db: ProfileDb & SqlExecutor;
  providers: MediaProvider[];
  /** Lets work go on after the answer is sent. */
  runInBackground: (work: Promise<unknown>) => void;
};

/** How long a first visit in a new language waits for the provider before showing what it holds. */
const firstVisitWaitMs = 2500;

const logFailed = (event: string, error: unknown, provider?: string) =>
  console.log(
    JSON.stringify({
      event,
      provider,
      error: error instanceof Error ? error.name : "unknown",
    }),
  );

/**
 * The title, in the language of the visit when its provider has it. Null when `viewerId` (null for a
 * visitor) may not see it: there is none, it is a custom one, or an adult one they did not turn on.
 */
async function readDetail(
  { db, providers, runInBackground }: TitleReadDeps,
  id: string,
  viewerId: string | null,
  locale: Locale,
): Promise<{ detail: MediaDetail; fresh: boolean } | null> {
  const stored = await getMediaDetail(db, id, viewerId);
  if (!stored) return null;

  const refresh = (signal?: AbortSignal) =>
    importMedia(
      { db, providers },
      stored.provider,
      stored.externalId,
      locale,
      signal,
    );
  if (isMissingLanguage(stored, locale)) {
    // The first visit in this language waits a moment for the provider, so the title and the
    // synopsis come in the right language. If it fails or is slow, this visit shows what we hold
    // and a later visit tries again.
    try {
      await refresh(AbortSignal.timeout(firstVisitWaitMs));
    } catch (error) {
      logFailed("media.refresh_failed", error, stored.provider);
    }
    // Read again: the refresh may have marked the title adult, hidden from this viewer (SAG-70).
    const again = await getMediaDetail(db, id, viewerId);
    return again && { detail: again, fresh: true };
  }
  const stale = isStale(stored);
  if (stale) {
    // The page does not wait for the provider: this visit shows what we hold, the next one the
    // fresh data. A failure only means it is tried again on a later visit.
    runInBackground(
      refresh().catch((error: unknown) =>
        logFailed("media.refresh_failed", error, stored.provider),
      ),
    );
  }
  return { detail: stored, fresh: !stale };
}

/** Everything of `TitleRead`, or null when this viewer may not see the title. */
export async function readTitle(
  deps: TitleReadDeps,
  id: string,
  viewerId: string | null,
  locale: Locale,
): Promise<TitleRead | null> {
  const { db } = deps;
  const read = await readDetail(deps, id, viewerId, locale);
  if (!read) return null;
  const { detail } = read;
  let final = read.fresh;

  // What Wikidata says is the same story. The page is useful without it, so a failure only hides
  // the list.
  const related = await getRelatedFormats(db, detail.id, viewerId).catch(
    (error: unknown) => {
      logFailed("media.related_failed", error);
      final = false;
      return [];
    },
  );

  // The sagas this title is part of, for its badge. The page does not need them either.
  const sagas = await getSagasOfMedia(db, detail.id).catch((error: unknown) => {
    logFailed("media.sagas_failed", error);
    final = false;
    return [];
  });

  // The next episode of a series or an anime, from TVmaze (SAG-90). The page shows without it
  // when it cannot be read.
  const nextEpisode =
    detail.type === "series" || detail.type === "anime"
      ? await getNextEpisode(db, detail.id).catch((error: unknown) => {
          logFailed("media.next_episode_failed", error);
          final = false;
          return null;
        })
      : null;

  return { detail, related, sagas, nextEpisode, final };
}

/**
 * The page of a title for a request with a session, always from the database: the title as this
 * person may see it, what they did with it, their lists and the reviews they may see. `user` is null
 * for a session with no account here yet, who sees what a visitor does.
 */
export async function readSessionTitle(
  deps: TitleReadDeps,
  user: { id: string } | null,
  id: string,
  locale: Locale,
  params: URLSearchParams,
) {
  const { db } = deps;
  const title = await readTitle(deps, id, user?.id ?? null, locale);
  if (!title) return null;
  const entry = user ? await getEntry(db, user.id, id, locale) : null;
  const lists = user ? await listsForTitle(db, user.id, id) : [];
  const reviews = await titleReviews(
    db,
    user,
    entry?.status ?? null,
    id,
    params,
  );
  return { ...title, entry, lists, reviews };
}
