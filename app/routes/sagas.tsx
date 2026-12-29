import { useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Form, Link } from "react-router";

import { inputClass, linkClass, primaryButtonClass } from "~/lib/ui";
import { languageAlternates } from "~/lib/meta";
import type { Route } from "./+types/sagas";
import { getInstance, localeOf } from "~/middleware/i18next";
import { isSignedIn } from "~server/auth/signed-in";
import { listSagas } from "~server/db/sagas";
import { listVisitorSagas } from "~server/sagas/visitor-copy";
import { getDb, getPageCache } from "~server/runtime-env";
import { inLanguage, pageAddresses } from "~server/locale-path";
import {
  fitQuery,
  normalizeQuery,
  queryMaxLength,
} from "~server/search/normalize";
import { privateRouteHeaders } from "~server/http/cache";

export async function loader(args: Route.LoaderArgs) {
  const { request, context } = args;
  const locale = localeOf(context);
  const { t } = getInstance(context);
  // The same limit as the search of titles, counted the same way (SAG-189); a longer text is cut,
  // not refused.
  const q = fitQuery(new URL(request.url).searchParams.get("q") ?? "");

  // The list is the same for everybody. A visitor gets the copy of the last hour, with no database
  // (SAG-355, ADR-091); a session reads the database, so an administrator sees a change at once.
  const sagas = (await isSignedIn(args))
    ? await listSagas(await getDb(), { search: q, locale })
    : await listVisitorSagas(getPageCache(), getDb, { search: q, locale });

  const title = t("sagas.title");
  return {
    q,
    // A text that is only an accent or a space has nothing to compare and finds every saga, so the
    // page must not say it was a search.
    searching: normalizeQuery(q) !== "",
    pageTitle: t("app.pageTitle", { title }),
    description: t("sagas.description"),
    ...pageAddresses((other) => inLanguage("/sagas", other), locale),
    sagas: sagas.map((saga) => ({
      slug: saga.slug,
      title: saga.titles[locale] || saga.title,
      works: saga.works,
      // A franchise is a Wikidata class of its own, not a format a person can follow.
      formats: saga.formats.filter((format) => format !== "franchise"),
    })),
  };
}

// The header of the page shows who is signed in, so no shared cache keeps it.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [];
  return [
    { title: loaderData.pageTitle },
    { name: "description", content: loaderData.description },
    // A search is a view of the same list, so it points at the list itself.
    { tagName: "link", rel: "canonical", href: loaderData.canonicalUrl },
    ...languageAlternates(loaderData.languageUrls),
  ];
}

export default function SagasPage({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const { q, searching, sagas } = loaderData;

  return (
    <main className="container mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-3xl font-bold">{t("sagas.title")}</h1>
      <p className="text-fg-muted mt-2">{t("sagas.intro")}</p>

      {/* A plain GET form: it works without JavaScript, and with it the router does the move. */}
      <Form
        method="get"
        action={lp("/sagas")}
        role="search"
        className="mt-6 flex flex-wrap items-end gap-2"
      >
        <div className="min-w-0 flex-[1_1_10rem]">
          <label htmlFor="sagas-q" className="font-semibold">
            {t("sagas.searchLabel")}
          </label>
          <input
            id="sagas-q"
            name="q"
            type="search"
            defaultValue={q}
            maxLength={queryMaxLength}
            autoComplete="off"
            placeholder={t("sagas.placeholder")}
            className={`${inputClass} placeholder:text-fg-muted`}
          />
        </div>
        <button type="submit" className={primaryButtonClass}>
          {t("search.submit")}
        </button>
      </Form>

      <p
        aria-live="polite"
        className="text-fg-muted mt-4 font-semibold break-words"
      >
        {searching
          ? t("sagas.resultsFor", { count: sagas.length, q })
          : t("sagas.count", { count: sagas.length })}
      </p>

      {sagas.length === 0 ? (
        <p className="mt-4">
          {searching ? t("sagas.noResults") : t("sagas.empty")}{" "}
          {searching ? (
            <Link to={lp("/sagas")} className={linkClass}>
              {t("sagas.showAll")}
            </Link>
          ) : null}
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {sagas.map((saga) => (
            <li
              key={saga.slug}
              className="border-border bg-surface-raised rounded-md border px-4 py-2"
            >
              <Link
                to={lp(`/sagas/${saga.slug}`)}
                className={`${linkClass} text-lg break-words`}
              >
                {saga.title}
              </Link>
              <p className="text-fg-muted pb-2 text-sm">
                {[
                  t("sagas.works", { count: saga.works }),
                  ...(saga.formats.length > 0
                    ? [
                        saga.formats
                          .map((format) => t(`media.formats.${format}`))
                          .join(", "),
                      ]
                    : []),
                ].join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
