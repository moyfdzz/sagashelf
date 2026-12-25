import type { Locale } from "../providers/types";
import {
  reviewQueryOf,
  titleReviews,
  type TitleReviews,
} from "../reviews/title-reviews";
import { edgeKey, withEdgeCopy } from "../trending/edge-copy";
import { isMissingLanguage } from "./import";
import { readTitle, type TitleRead, type TitleReadDeps } from "./title-read";

/**
 * What the page of a title reads from the database for a visitor, kept at the edge so a second visit
 * opens no database (SAG-355, ADR-091). Only the data is kept: the page is drawn on every request, so
 * its headers and its CSP nonce stay those of a fresh page. Never used for a request with a session.
 */
export type VisitorTitle = Omit<TitleRead, "detail"> & {
  /** Without the date of the last refresh: a copy is JSON, and only the read needs it. */
  detail: Omit<TitleRead["detail"], "fetchedAt">;
  reviews: TitleReviews;
};

const hour = 60 * 60;

/**
 * A title with no review a visitor may see changes only when its provider does: a day. With a
 * review, an hour, which is then the longest a review taken down by a moderator, or one of a
 * profile that turned private, stays on the page of a visitor.
 */
const titleCopySeconds = { quiet: 24 * hour, reviewed: hour };

/**
 * How long this answer may be kept. A title still without the language of the visit is not kept, so
 * the next visit asks its provider again; nor one a later read would complete or renew (`final`).
 */
function secondsFor(value: VisitorTitle | null, locale: Locale): number {
  if (!value || !value.final || isMissingLanguage(value.detail, locale)) {
    return 0;
  }
  const { page, items } = value.reviews;
  return page === 1 && items.length === 0
    ? titleCopySeconds.quiet
    : titleCopySeconds.reviewed;
}

function isVisitorTitle(body: unknown, id: string): VisitorTitle | null {
  const copy = body as Partial<VisitorTitle> | null;
  return copy?.detail?.id === id &&
    Array.isArray(copy.related) &&
    Array.isArray(copy.sagas) &&
    Array.isArray(copy.reviews?.items)
    ? (copy as VisitorTitle)
    : null;
}

const dayMs = 24 * 60 * 60 * 1000;

/**
 * The rule of `getNextEpisode` again, for a copy read hours after it was made: an episode whose date
 * is more than a day old is no longer the next one.
 */
function stillNext(
  episode: VisitorTitle["nextEpisode"],
  now: number,
): VisitorTitle["nextEpisode"] {
  const oldest = new Date(now - dayMs).toISOString().slice(0, 10);
  return episode && episode.airDate >= oldest ? episode : null;
}

/**
 * The title as a visitor sees it, with the page of reviews that `params` asks for, or null when a
 * visitor may not see it (never kept, so a new title shows at once). The database is opened only
 * when there is no copy.
 */
export async function readVisitorTitle(options: {
  cache: Cache | null;
  /** Opens the database: called only when there is no copy. */
  read: () => Promise<TitleReadDeps>;
  id: string;
  locale: Locale;
  params: URLSearchParams;
  now?: number;
}): Promise<VisitorTitle | null> {
  const { cache, read, id, locale, params, now = Date.now() } = options;
  const { order, page } = reviewQueryOf(params);
  const value = await withEdgeCopy<VisitorTitle | null>({
    cache,
    key: edgeKey("title", "v1", {
      id,
      locale,
      reviews: order,
      page: String(page),
    }),
    seconds: (answer) => secondsFor(answer, locale),
    parse: (body) => isVisitorTitle(body, id),
    load: async () => {
      const deps = await read();
      const title = await readTitle(deps, id, null, locale);
      if (!title) return null;
      const reviews = await titleReviews(deps.db, null, null, id, params);
      return { ...title, reviews };
    },
  });
  return value && { ...value, nextEpisode: stillNext(value.nextEpisode, now) };
}
