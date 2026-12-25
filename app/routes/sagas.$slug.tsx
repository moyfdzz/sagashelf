import { Trans, useTranslation } from "react-i18next";
import { data, Link } from "react-router";

import { shareMeta } from "~/lib/meta";
import { linkClass } from "~/lib/ui";
import type { Route } from "./+types/sagas.$slug";
import { WikidataLink } from "~/components/WikidataLink";
import { getInstance, getLocale } from "~/middleware/i18next";
import { getOptionalUser } from "~server/auth/require";
import { isSignedIn } from "~server/auth/signed-in";
import { signInPath } from "~server/auth/sign-in-url";
import { getSagaBySlug, getSagaProgress } from "~server/db/sagas";
import { getDb, getPageCache } from "~server/runtime-env";
import { absoluteUrl } from "~server/host";
import { pageAddresses, sagaPath } from "~server/locale-path";
import { imageSrc } from "~server/images/sources";
import { sagaJsonLd } from "~server/seo/json-ld";
import {
  groupMembers,
  memberLabel,
  orderMembers,
  ordersDiffer,
  sagaCover,
  sagaTotals,
  startHint,
  type SagaOrder,
} from "~server/sagas/view";
import { mediaPath } from "~server/media/slug";
import { privateRouteHeaders } from "~server/http/cache";
import { isSagaSlug } from "~server/sagas/saga-slug";
import { readVisitorSaga } from "~server/sagas/visitor-copy";

// The two orders are targets of 40 px like every other control (SAG-258).
const orderLinkClass = "inline-flex min-h-10 items-center";

export async function loader(args: Route.LoaderArgs) {
  const { params, request, context } = args;
  if (!isSagaSlug(params.slug)) {
    throw data(null, { status: 404 });
  }

  // A visitor gets the saga the page read for a visitor before, with no database when a copy is
  // kept (SAG-355, ADR-091). A session always reads the database: who is looking decides whether an
  // adult title of the saga is linked (SAG-70).
  const signedIn = await isSignedIn(args);
  const user = signedIn ? await getOptionalUser(args) : null;
  const saga = signedIn
    ? await getSagaBySlug(await getDb(), params.slug, user?.id ?? null)
    : await readVisitorSaga(getPageCache(), getDb, params.slug);
  if (!saga) throw data(null, { status: 404 });

  const locale = getLocale(context) === "en" ? "en" : "es";
  const url = new URL(request.url);
  // Two orders are offered only when the story is not told in the order the works came out.
  const canChooseOrder = ordersDiffer(saga.members);
  const order: SagaOrder =
    canChooseOrder && url.searchParams.get("order") === "story"
      ? "story"
      : "release";
  const ordered = orderMembers(saga.members, order);

  // What the signed-in person has done with the works we hold. Everyone else sees the same page.
  const progress = user
    ? await getSagaProgress(
        await getDb(),
        user.id,
        ordered.flatMap((member) => (member.media ? [member.media.id] : [])),
      )
    : new Map();
  const totals = sagaTotals(ordered, progress);
  const hint = startHint(ordered, progress);

  const { t } = getInstance(context);
  const title = saga.titles[locale] || saga.title;
  const { canonicalUrl, languageUrls } = pageAddresses(
    (other) => sagaPath(saga.slug, other),
    locale,
  );
  const description = t("saga.description", { count: ordered.length, title });
  // The card of a shared link shows the cover of the first work, through our image proxy.
  const cover = imageSrc(sagaCover(saga.members), "w500");
  const shareImageUrl = cover ? absoluteUrl(cover) : null;
  const hintLabel = hint ? memberLabel(hint.member, locale) : null;

  return {
    slug: saga.slug,
    title,
    pageTitle: t("app.pageTitle", { title }),
    description,
    canonicalUrl,
    languageUrls,
    shareImageUrl,
    jsonLd: sagaJsonLd({
      name: title,
      description,
      url: canonicalUrl,
      image: shareImageUrl,
    }),
    count: ordered.length,
    order,
    canChooseOrder,
    groups: groupMembers(ordered, locale, progress),
    signedIn: user !== null,
    signInPath: user ? null : signInPath(request.url),
    totals,
    hint:
      hint && hintLabel
        ? {
            kind: hint.kind,
            label: hintLabel,
            href: hint.member.media
              ? mediaPath(
                  hint.member.media.type,
                  hintLabel,
                  hint.member.media.id,
                  locale,
                )
              : null,
          }
        : null,
  };
}

// The page shows what this person has done, so no shared cache keeps it.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [];
  return [
    ...shareMeta({
      pageTitle: loaderData.pageTitle,
      title: loaderData.title,
      description: loaderData.description,
      canonicalUrl: loaderData.canonicalUrl,
      languageUrls: loaderData.languageUrls,
      imageUrl: loaderData.shareImageUrl,
    }),
    // A data block, not a script that runs, so the page's CSP does not need to allow it.
    { "script:ld+json": loaderData.jsonLd },
  ];
}

export default function SagaPage({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const saga = loaderData;
  const { totals } = saga;

  return (
    <main className="container mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-3xl font-bold">{saga.title}</h1>
      <p className="text-fg-muted mt-2 font-semibold">
        {t("saga.summary", { count: saga.count })}
      </p>

      {saga.signedIn ? (
        <section aria-labelledby="saga-progress" className="mt-6">
          <h2 id="saga-progress" className="text-xl font-semibold">
            {t("saga.progress.title")}
          </h2>
          {totals.percent !== null && totals.percent > 0 ? (
            <>
              <progress
                aria-label={t("saga.progress.label")}
                value={totals.percent}
                max={100}
                className="mt-2 block h-2 w-full max-w-md"
              />
              <p className="mt-1">
                {t("saga.progress.summary", {
                  percent: totals.percent,
                  completed: totals.completed,
                  total: totals.inCatalog,
                })}
              </p>
            </>
          ) : (
            <p className="text-fg-muted mt-2">{t("saga.progress.none")}</p>
          )}
        </section>
      ) : (
        <p className="mt-4">
          <a
            href={saga.signInPath ?? "/sign-in"}
            rel="nofollow"
            className={linkClass}
          >
            {t("saga.signIn")}
          </a>
        </p>
      )}

      {saga.hint ? (
        <p className="mt-4">
          <span className="mr-1 font-semibold">
            {t(`saga.hint.${saga.hint.kind}`)}
          </span>
          {saga.hint.href ? (
            <Link to={saga.hint.href} className={linkClass}>
              {saga.hint.label}
            </Link>
          ) : (
            saga.hint.label
          )}
        </p>
      ) : null}

      {saga.canChooseOrder ? (
        <nav aria-label={t("saga.order.label")} className="mt-4 flex gap-4">
          {(["release", "story"] as const).map((order) => (
            <Link
              key={order}
              to={order === "story" ? "?order=story" : "."}
              aria-current={saga.order === order ? "page" : undefined}
              className={
                saga.order === order
                  ? `${orderLinkClass} font-semibold underline underline-offset-4`
                  : linkClass
              }
            >
              {t(`saga.order.${order}`)}
            </Link>
          ))}
        </nav>
      ) : null}

      {saga.groups.map((group) => (
        <section key={group.format} className="mt-8">
          <h2 className="text-xl font-semibold">
            {t(`media.formats.${group.format}`)}
          </h2>
          <ol className="mt-2 space-y-2">
            {group.items.map((item) => (
              <li key={item.qid}>
                {item.href ? (
                  <Link to={item.href} className={linkClass}>
                    {item.label}
                  </Link>
                ) : (
                  item.label
                )}
                {item.year ? (
                  <span className="text-fg-muted ml-2">
                    {t("search.year", { year: item.year })}
                  </span>
                ) : null}
                {item.entry ? (
                  <span className="text-fg-muted block text-sm">
                    {t("saga.entry", {
                      status: t(`library.status.${item.entry.status}`),
                      percent: item.entry.percent,
                    })}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ))}

      <p className="text-fg-muted mt-10 text-sm">{t("saga.notHeld")}</p>
      {/* A signed-in person can say what is missing (SAG-93); a visitor is offered to sign in above.
          A plain anchor: the page reads the session, so it is a document of its own (ADR-018). */}
      {saga.signedIn ? (
        <p className="mt-2 text-sm">
          <a href={`/sagas/${saga.slug}/suggest`} className={linkClass}>
            {t("saga.suggest")}
          </a>
        </p>
      ) : null}
      <p className="text-fg-muted mt-2 text-sm">
        <Trans
          i18nKey="media.relationsSource"
          components={{ wikidata: <WikidataLink /> }}
        />
      </p>
    </main>
  );
}
