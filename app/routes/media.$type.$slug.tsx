import { Trans, useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import {
  data,
  Link,
  redirect,
  type ShouldRevalidateFunctionArgs,
} from "react-router";

import { noindexMeta, shareMeta } from "~/lib/meta";
import { localizePath } from "~/lib/site-paths";
import { externalLinkClass, linkClass, textLinkClass } from "~/lib/ui";
import type { Route } from "./+types/media.$type.$slug";
import { AddToList } from "~/components/lists/AddToList";
import { TitleReviews } from "~/components/reviews/TitleReviews";
import { TitleLibrary } from "~/components/TitleLibrary";
import { TitleVolumes } from "~/components/TitleVolumes";
import { TvmazeLink } from "~/components/TvmazeLink";
import { WayBack } from "~/components/WayBack";
import { WikidataLink } from "~/components/WikidataLink";
import { useFormatters } from "~/lib/format";
import { getInstance, getLocale } from "~/middleware/i18next";
import { getOptionalUser } from "~server/auth/require";
import { signInPath } from "~server/auth/sign-in-url";
import { listsForTitle } from "~server/db/list-items";
import { getEntry } from "~server/db/library";
import { getMediaDetail } from "~server/db/media-detail";
import { absoluteUrl } from "~server/host";
import { pageAddresses } from "~server/locale-path";
import { getNextEpisode } from "~server/db/next-episodes";
import { getSagasOfMedia } from "~server/db/sagas";
import { getRelatedFormats } from "~server/db/wikidata-store";
import { imageSrc } from "~server/images/sources";
import { importMedia, isMissingLanguage, isStale } from "~server/media/import";
import { buildJsonLd, shortDescription } from "~server/media/json-ld";
import { groupRelated } from "~server/media/related";
import { idFromSlug, isMediaKind, mediaPath } from "~server/media/slug";
import { entryBackPath } from "~server/library/back";
import { searchBackPath } from "~server/search/path";
import { getDb, getMediaProviders, runInBackground } from "~server/runtime-env";
import { pickTitle } from "~server/db/titles";
import { mediaSource, titleSummary } from "~/lib/media";
import { privateRouteHeaders } from "~server/http/cache";
import { titleReviews } from "~server/reviews/title-reviews";
import { likeAction } from "~server/social/like-action";

export type {
  ReviewItem,
  TitleReviews as TitleReviewsData,
} from "~server/reviews/title-reviews";

/** How long a first visit in a new language waits for the provider before showing what it holds. */
const firstVisitWaitMs = 2500;

const logRefreshFailed = (provider: string, error: unknown) =>
  console.log(
    JSON.stringify({
      event: "media.refresh_failed",
      provider,
      error: error instanceof Error ? error.name : "unknown",
    }),
  );

const openGraphType = {
  movie: "video.movie",
  series: "video.tv_show",
  anime: "video.other",
  book: "book",
  manga: "book",
} as const;

export async function loader(args: Route.LoaderArgs) {
  const { params, request, context } = args;
  const id = idFromSlug(params.slug);
  if (!id || !isMediaKind(params.type)) throw data(null, { status: 404 });

  const db = await getDb();
  // Who looks decides whether an adult title shows (SAG-70); for anybody else it is a 404.
  const user = await getOptionalUser(args);
  const viewerId = user?.id ?? null;
  const stored = await getMediaDetail(db, id, viewerId);
  if (!stored) throw data(null, { status: 404 });
  let detail = stored;

  const locale = getLocale(context) === "en" ? "en" : "es";
  const refresh = (signal?: AbortSignal) =>
    importMedia(
      { db, providers: getMediaProviders() },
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
      logRefreshFailed(stored.provider, error);
    }
    // Read again: the refresh may have marked the title adult, hidden from this viewer (SAG-70).
    const fresh = await getMediaDetail(db, id, viewerId);
    if (!fresh) throw data(null, { status: 404 });
    detail = fresh;
  } else if (isStale(stored)) {
    // The page does not wait for the provider: this visit shows what we hold, the next one the
    // fresh data. A failure only means it is tried again on a later visit.
    runInBackground(
      refresh().catch((error: unknown) =>
        logRefreshFailed(stored.provider, error),
      ),
    );
  }

  // The words in the address are for people. A wrong or old one goes to the right one, in the
  // language of the address (SAG-311): the bare address is English, `/es` Spanish. The address is
  // compared through the params and not `url.pathname`: when a person moves here from another
  // page, the request is for the data of the page (`<address>.data`), which never equals the path
  // and would send the browser to the same address again and again.
  const title = pickTitle(detail, locale);
  const url = new URL(request.url);
  const alternates = {
    en: mediaPath(detail.type, pickTitle(detail, "en"), detail.id, "en"),
    es: mediaPath(detail.type, pickTitle(detail, "es"), detail.id, "es"),
  };
  const path = alternates[locale];
  if (localizePath(`/media/${params.type}/${params.slug}`, locale) !== path) {
    return redirect(path, 301);
  }

  const other = locale === "es" ? "en" : "es";
  const synopsisLocale = detail.synopsis[locale] ? locale : other;
  const synopsis = detail.synopsis[synopsisLocale] ?? null;

  // What the signed-in person has done with this title. The page is the same for everyone
  // otherwise, so only this block changes.
  const entry = user ? await getEntry(db, user.id, detail.id, locale) : null;
  // The lists of the person, for the button "Add to a list"; a visitor has none.
  const lists = user ? await listsForTitle(db, user.id, detail.id) : [];
  const library = user
    ? {
        signedIn: true as const,
        status: entry?.status ?? null,
        progress: entry?.progress ?? 0,
        progressUnit: entry?.progressUnit ?? null,
        progressTotal: entry?.progressTotal ?? null,
        // The episodes of the catalog, specials not counted: the end of a series.
        totalEpisodes: detail.seasons
          .filter((season) => season.number > 0)
          .reduce((sum, season) => sum + season.episodes.length, 0),
      }
    : {
        signedIn: false as const,
        status: null,
        signInPath: signInPath(request.url),
      };

  // What Wikidata says is the same story. The page is useful without it, so a failure only hides
  // the list.
  const related = groupRelated(
    await getRelatedFormats(db, detail.id, viewerId).catch((error: unknown) => {
      console.log(
        JSON.stringify({
          event: "media.related_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      return [];
    }),
    locale,
  );

  // The sagas this title is part of, for its badge. The page does not need them either.
  const sagas = (
    await getSagasOfMedia(db, detail.id).catch((error: unknown) => {
      console.log(
        JSON.stringify({
          event: "media.sagas_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      return [];
    })
  ).map((saga) => ({
    slug: saga.slug,
    title: saga.titles[locale] || saga.title,
  }));

  // The next episode of a series or an anime, from TVmaze (SAG-90). The page shows without it
  // when it cannot be read.
  const nextEpisode =
    detail.type === "series" || detail.type === "anime"
      ? await getNextEpisode(db, detail.id).catch((error: unknown) => {
          console.log(
            JSON.stringify({
              event: "media.next_episode_failed",
              error: error instanceof Error ? error.name : "unknown",
            }),
          );
          return null;
        })
      : null;

  // The reviews the viewer may see, and whether they may write one (SAG-22).
  const reviews = await titleReviews(
    db,
    user,
    entry?.status ?? null,
    detail.id,
    url.searchParams,
  );

  const { t } = getInstance(context);
  const synopsisDescription = shortDescription(synopsis);
  const description = synopsisDescription ?? titleSummary(t, locale, detail);
  const poster = imageSrc(detail.imageUrl, "w342");
  const shareImage = imageSrc(detail.imageUrl, "w500");
  // Each language of a title is a page of its own (SAG-311, ADR-075), on the apex domain whatever
  // host served it (ADR-074).
  const { canonicalUrl, languageUrls } = pageAddresses(
    (other) => alternates[other],
    locale,
  );
  const shareImageUrl = shareImage ? absoluteUrl(shareImage) : null;

  return {
    id: detail.id,
    // The address of this title in each language, for the language switch.
    alternates,
    languageUrls,
    // The results the person came from, when they came from the search. The page is private, so
    // it can depend on where the visit started.
    backToSearch: searchBackPath(request.headers.get("Referer"), url.origin),
    // The entry the person came from (its "View the title page" link), when they came from one.
    backToEntry: entryBackPath(request.headers.get("Referer"), url.origin),
    path,
    library,
    lists,
    reviews,
    type: detail.type,
    title,
    pageTitle: t("app.pageTitle", { title }),
    originalTitle: detail.originalTitle,
    creators: detail.creators,
    genres: detail.genres,
    year: detail.year,
    status: detail.status,
    synopsis,
    synopsisLocale,
    description,
    poster,
    seasons: detail.seasons,
    volumes: detail.volumes,
    related,
    sagas,
    nextEpisode,
    source: mediaSource(detail.provider, detail.externalId),
    canonicalUrl,
    shareImageUrl,
    adult: detail.adult,
    jsonLd: buildJsonLd({
      type: detail.type,
      externalId: detail.externalId,
      title,
      originalTitle: detail.originalTitle,
      description: synopsisDescription,
      year: detail.year,
      creators: detail.creators,
      url: canonicalUrl,
      image: shareImageUrl,
      seasonCount: detail.seasons.filter((season) => season.number > 0).length,
    }),
  };
}

// The block of the library shows what this person has done, so no shared cache keeps the page.
export const headers = privateRouteHeaders;

/** The like of a review (ADR-056). A form sent without JavaScript comes back to the reviews. */
export function action(args: Route.ActionArgs) {
  return likeAction(args, (request) => {
    const url = new URL(request.url);
    return `${url.pathname}${url.search}#reviews`;
  });
}

// The like button keeps its own count from the answer: reading the page again would ask the
// providers and every block of the page for one like. Every other form (the library buttons, the
// lists) needs the page read again, or it would show the entry as it was before.
export function shouldRevalidate({
  formMethod,
  formData,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  return formMethod === "POST" && formData?.has("activityId")
    ? false
    : defaultShouldRevalidate;
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [];
  // An adult title (SAG-70) is seen only by a person who turned it on: nothing for a search engine,
  // and no card or data block that would show it where the link is shared.
  if (loaderData.adult) {
    return [{ title: loaderData.pageTitle }, noindexMeta];
  }
  return [
    ...shareMeta({
      pageTitle: loaderData.pageTitle,
      title: loaderData.title,
      description: loaderData.description,
      canonicalUrl: loaderData.canonicalUrl,
      languageUrls: loaderData.languageUrls,
      imageUrl: loaderData.shareImageUrl,
      ogType: openGraphType[loaderData.type],
    }),
    // A data block, not a script that runs, so the page's CSP does not need to allow it.
    { "script:ld+json": loaderData.jsonLd },
  ];
}

function utcDayStart(value: string): number {
  return Date.parse(`${value}T00:00:00Z`);
}

export default function MediaDetail({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const { formatDate } = useFormatters();
  const item = loaderData;

  return (
    <main className="container mx-auto max-w-3xl px-4 py-10">
      <WayBack
        key={item.id}
        toSearch={item.backToSearch}
        toEntry={item.backToEntry}
      />
      <div className="flex flex-col gap-6 sm:flex-row">
        {item.poster ? (
          <img
            src={item.poster}
            alt={t("media.posterAlt", { title: item.title })}
            width={342}
            height={513}
            className="border-border h-auto w-48 max-w-full shrink-0 self-start rounded-md border"
          />
        ) : null}
        <div>
          <h1 className="text-3xl font-bold">
            {item.title}
            {item.year ? (
              <span className="text-fg-muted font-normal">
                {" "}
                {t("search.year", { year: item.year })}
              </span>
            ) : null}
          </h1>
          {item.originalTitle ? (
            <p className="text-fg-muted mt-1">
              {t("media.originalTitle", { title: item.originalTitle })}
            </p>
          ) : null}
          {item.creators.length > 0 ? (
            <p className="mt-2">
              {t("media.by", { names: item.creators.join(", ") })}
            </p>
          ) : null}
          <p className="text-fg-muted mt-2 font-semibold">
            {item.status === "unknown"
              ? t(`media.kinds.${item.type}`)
              : t("media.summary", {
                  kind: t(`media.kinds.${item.type}`),
                  status: t(`media.status.${item.status}`),
                })}
          </p>
          {item.nextEpisode ? (
            <p className="mt-2">
              {t(
                item.nextEpisode.season !== null &&
                  item.nextEpisode.number !== null
                  ? item.nextEpisode.name
                    ? "media.nextEpisodeNamed"
                    : "media.nextEpisode"
                  : "media.nextEpisodeDate",
                {
                  season: item.nextEpisode.season,
                  number: item.nextEpisode.number,
                  name: item.nextEpisode.name,
                  date: formatDate(utcDayStart(item.nextEpisode.airDate)),
                },
              )}{" "}
              <span className="text-fg-muted text-sm">
                <Trans
                  i18nKey="media.nextEpisodeSource"
                  components={{ tvmaze: <TvmazeLink /> }}
                />
              </span>
            </p>
          ) : null}
          {item.sagas.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {item.sagas.map((saga) => (
                <li key={saga.slug}>
                  <Trans
                    i18nKey="media.partOfSaga"
                    values={{ title: saga.title }}
                    components={{
                      saga: (
                        <Link
                          to={lp(`/sagas/${saga.slug}`)}
                          className={textLinkClass}
                        />
                      ),
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          {item.genres.length > 0 ? (
            <ul
              aria-label={t("media.genres")}
              className="mt-3 flex flex-wrap gap-2"
            >
              {item.genres.map((genre) => (
                <li
                  key={genre}
                  className={`border-border bg-surface-raised text-fg-muted rounded-full border px-2.5 text-sm font-semibold ${
                    item.library.signedIn ? "" : "py-0.5"
                  }`}
                >
                  {item.library.signedIn ? (
                    // A plain link: the library has its own security policy (ADR-018). A visitor
                    // has no library, so for them it stays a label.
                    <a
                      href={`/library?genre=${genre}`}
                      className="hover:text-link-hover focus-visible:outline-accent inline-flex min-h-10 items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      {t(`genres.${genre}`)}
                    </a>
                  ) : (
                    t(`genres.${genre}`)
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          <h2 className="mt-6 text-xl font-semibold">{t("media.synopsis")}</h2>
          {item.synopsis ? (
            <p lang={item.synopsisLocale} className="mt-2">
              {item.synopsis}
            </p>
          ) : (
            <p className="text-fg-muted mt-2">{t("media.noSynopsis")}</p>
          )}

          {item.source ? (
            <p className="mt-4">
              <a
                href={item.source.url}
                rel="noreferrer"
                className={externalLinkClass}
              >
                {t(`media.viewOn.${item.source.name}`)}
              </a>
            </p>
          ) : null}

          <div className="mt-6">
            {item.library.signedIn ? (
              <>
                <TitleLibrary
                  id={item.id}
                  title={item.title}
                  entry={item.library}
                />
                <AddToList mediaId={item.id} lists={item.lists} />
              </>
            ) : (
              <a href={item.library.signInPath} className={linkClass}>
                {t("media.library.signIn")}
              </a>
            )}
          </div>
        </div>
      </div>

      {item.seasons.length > 0 ? (
        <section className="mt-10">
          <h2 className="text-xl font-semibold">{t("media.seasons")}</h2>
          <ul className="mt-3 space-y-2">
            {item.seasons.map((season) => (
              <li
                key={season.number}
                className="border-border bg-surface-raised rounded-md border"
              >
                <details>
                  <summary className="cursor-pointer px-4 py-3 font-semibold">
                    {season.title ??
                      t("media.season", { number: season.number })}
                    <span className="text-fg-muted font-normal">
                      {t("media.seasonDetails", {
                        count: season.episodes.length,
                        context: season.airDate ? "dated" : undefined,
                        date: season.airDate
                          ? formatDate(utcDayStart(season.airDate))
                          : "",
                      })}
                    </span>
                  </summary>
                  <ol className="border-border space-y-1 border-t px-4 py-3">
                    {season.episodes.map((episode) => (
                      <li key={episode.number}>
                        {t("media.episodeLine", {
                          number: episode.number,
                          title:
                            episode.title ??
                            t("media.episode", { number: episode.number }),
                        })}
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {item.volumes ? <TitleVolumes {...item.volumes} /> : null}

      {item.related.length > 0 ? (
        <section className="mt-10">
          <h2 className="text-xl font-semibold">{t("media.otherFormats")}</h2>
          {item.sagas.length > 0 ? (
            // The saga page lists every work in order: the list below is only a part of it.
            <p className="mt-1">
              {item.sagas.map((saga) => (
                <Link
                  key={saga.slug}
                  to={lp(`/sagas/${saga.slug}`)}
                  className={linkClass}
                >
                  {t("media.seeSaga", { title: saga.title })}
                </Link>
              ))}
            </p>
          ) : null}
          {item.related.map((group) => (
            <div key={group.format} className="mt-3">
              <h3 className="font-semibold">
                {t(`media.formats.${group.format}`)}
              </h3>
              <ul className="mt-1 list-disc space-y-1 pl-6">
                {group.items.map((related) => (
                  <li key={related.qid}>
                    {related.href ? (
                      <Link to={related.href} className={linkClass}>
                        {related.label}
                      </Link>
                    ) : (
                      related.label
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="text-fg-muted mt-3 text-sm">
            <Trans
              i18nKey="media.relationsSource"
              components={{
                wikidata: <WikidataLink />,
              }}
            />
          </p>
        </section>
      ) : null}

      <TitleReviews reviews={item.reviews} mediaId={item.id} path={item.path} />

      <p className="text-fg-muted mt-10 text-sm">
        <Trans
          i18nKey="media.sources"
          values={{
            source: item.source?.label ?? "TMDB",
          }}
          components={{
            credits: <Link to={lp("/credits")} className={textLinkClass} />,
          }}
        />
      </p>
    </main>
  );
}
