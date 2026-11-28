import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form } from "react-router";

import type { Route } from "./+types/library.custom";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { StatusRegion } from "~/components/StatusRegion";
import { linkClass, primaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { listOwnCustomEntries } from "~server/db/custom-entries";
import { asCustomNotice, maxCustomEntries } from "~server/custom/schema";
import { mergePrivateHeaders } from "~server/http/cache";
import { getClerkKeys, getDb } from "~server/runtime-env";

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  // Only the titles of the person of the session: nobody else's are ever asked for.
  const entries = await listOwnCustomEntries(await getDb(), user.id);
  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("custom.title") }),
    publishableKey: keys.publishableKey,
    notice: asCustomNotice(params.get("notice")),
    entries: entries.map((entry) => ({
      mediaId: entry.mediaId,
      title: entry.title,
      kind: entry.kind,
      year: entry.year,
      state: entry.state,
      inLibrary: entry.inLibrary,
    })),
    made: entries.length,
    maxCustomEntries,
  }));
}

// A page with a person's things is never kept by a shared cache, and not indexed. The titles are
// added at `/library/custom/new` and changed at `/library/custom/:mediaId`: this page only reads.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    { name: "robots", content: "noindex, nofollow" },
  ];
}

export default function CustomTitles({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const { entries, made } = loaderData;
  const atLimit = made >= loaderData.maxCustomEntries;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <p>
          {/* A page of the session: a plain anchor (ADR-018). */}
          <BackLink to="/library">{t("library.editor.back")}</BackLink>
        </p>
        <h1 className="mt-4 text-3xl font-bold">{t("custom.title")}</h1>
        <p className="text-fg-muted mt-2">{t("custom.intro")}</p>
        <p className="text-fg-muted mt-2 text-sm">
          {t("custom.used", { made, max: loaderData.maxCustomEntries })}
        </p>
        {atLimit ? (
          <p className="text-fg-muted mt-4">
            {t("custom.errors.limit", { max: loaderData.maxCustomEntries })}
          </p>
        ) : (
          <p className="mt-4">
            <a
              href="/library/custom/new"
              className={`${primaryButtonClass} inline-block`}
            >
              {t("custom.newLink")}
            </a>
          </p>
        )}

        <StatusRegion
          message={
            loaderData.notice ? t(`custom.notices.${loaderData.notice}`) : null
          }
        />

        {entries.length === 0 ? (
          <p className="text-fg-muted mt-6">{t("custom.empty")}</p>
        ) : (
          <ul className="mt-6 space-y-3">
            {entries.map((entry) => (
              <li
                key={entry.mediaId}
                className="border-border bg-surface-raised rounded-md border p-4"
              >
                <p className="text-lg font-semibold break-words">
                  {entry.title}
                </p>
                <p className="text-fg-muted mt-1 flex flex-wrap gap-x-3 text-sm font-semibold">
                  <span>
                    {t(`media.kinds.${entry.kind}`)}
                    {entry.year
                      ? ` ${t("search.year", { year: entry.year })}`
                      : ""}
                  </span>
                  <span>{t(`custom.state.${entry.state}`)}</span>
                </p>
                <div className="mt-2 flex flex-wrap gap-x-4">
                  <a
                    href={`/library/custom/${entry.mediaId}`}
                    className={linkClass}
                  >
                    {t("custom.editLink")}
                  </a>
                  {entry.inLibrary ? (
                    <a href={`/library/${entry.mediaId}`} className={linkClass}>
                      {t("custom.libraryLink")}
                    </a>
                  ) : (
                    // A title taken out of the library can be put back (SAG-19).
                    <Form
                      method="post"
                      action={`/library/custom/${entry.mediaId}`}
                      reloadDocument
                    >
                      <input type="hidden" name="intent" value="track" />
                      <button type="submit" className={linkClass}>
                        {t("custom.track")}
                      </button>
                    </Form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </ClerkSession>
  );
}
