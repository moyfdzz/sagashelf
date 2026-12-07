import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/admin.moderation.sagas";
import { noindexMeta } from "~/lib/meta";
import { AdminNav } from "~/components/AdminNav";
import { ClerkSession } from "~/components/ClerkSession";
import { ProfilePagination } from "~/components/ProfilePagination";
import { StatusRegion } from "~/components/StatusRegion";
import { useFormatters } from "~/lib/format";
import {
  dangerButtonClass,
  inputClass,
  linkClass,
  primaryButtonClass,
  textLinkClass,
} from "~/lib/ui";
import { getInstance, getLocale } from "~/middleware/i18next";
import { readAdminWrite } from "~server/auth/admin-write";
import { requireRole } from "~server/auth/require";
import { maxPage } from "~server/db/people-lists";
import {
  acceptSuggestion,
  listPendingSuggestions,
  rejectSuggestion,
  suggestionQueuePageSize,
} from "~server/db/saga-suggestions";
import { privateRouteHeaders } from "~server/http/cache";
import { pageParam } from "~server/http/page-param";
import { sagaPath } from "~server/locale-path";
import { getClerkKeys, getDb } from "~server/runtime-env";
import { suggestionDecisionSchema } from "~server/sagas/suggestion-schema";
import {
  asSuggestionDecisionError,
  asSuggestionDecisionNotice,
  maxSuggestionDecisionBytes,
} from "~server/sagas/suggestion-values";

const back = "/admin/moderation/sagas";

/** Where the administrator looks for the item of a work given by its title. */
const wikidataSearch = (work: string) =>
  `https://www.wikidata.org/w/index.php?search=${encodeURIComponent(work)}`;

export async function loader(args: Route.LoaderArgs) {
  await requireRole(args, "admin");
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const locale = getLocale(args.context) === "en" ? "en" : "es";
  const params = new URL(args.request.url).searchParams;
  const page = pageParam(args.request, maxPage);
  // One row more than a page tells whether there is a next one.
  const rows = await listPendingSuggestions(
    await getDb(),
    suggestionQueuePageSize + 1,
    (page - 1) * suggestionQueuePageSize,
  );
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("admin.sagaSuggestions.title") }),
    publishableKey: keys.publishableKey,
    notice: asSuggestionDecisionNotice(params.get("notice")),
    error: asSuggestionDecisionError(params.get("error")),
    page,
    hasMore: rows.length > suggestionQueuePageSize,
    suggestions: rows.slice(0, suggestionQueuePageSize).map((row) => ({
      id: row.id,
      saga: row.sagaTitles[locale],
      sagaHref: sagaPath(row.sagaSlug, locale),
      editHref: `/admin/sagas/${row.sagaId}`,
      work: row.work,
      searchHref: wikidataSearch(row.work),
      qid: row.qid,
      note: row.note,
      username: row.username,
      createdAt: row.createdAt.getTime(),
    })),
  }));
}

/**
 * Accepts a suggestion (adds its item to the saga) or turns it down, as the administrator of the
 * session, and goes back to the queue saying how it went.
 */
export async function action(args: Route.ActionArgs) {
  const { user, form } = await readAdminWrite(
    args,
    "moderation",
    maxSuggestionDecisionBytes,
  );
  const parsed = suggestionDecisionSchema.safeParse(form);
  if (!parsed.success) {
    // An accept whose item is not one is the mistake a person can make here; the rest (an id that
    // is not one, a field the page does not have) is a form the page never sends.
    const onlyTheItem = parsed.error.issues.every(
      (issue) => issue.path[0] === "qid",
    );
    const error =
      form.decision === "accept" && onlyTheItem
        ? "invalid_qid"
        : "invalid_request";
    return redirect(`${back}?error=${error}`, { status: 303 });
  }
  const db = await getDb();
  const decision = parsed.data;
  if (decision.decision === "reject") {
    const done = await rejectSuggestion(db, user.id, decision.id);
    return redirect(`${back}?${done ? "notice=rejected" : "error=changed"}`, {
      status: 303,
    });
  }
  const outcome = await acceptSuggestion(
    db,
    user.id,
    decision.id,
    decision.qid,
  );
  return redirect(
    `${back}?${outcome === "changed" ? "error=changed" : `notice=${outcome}`}`,
    { status: 303 },
  );
}

// A page with an administrator's work is never kept by a shared cache, and not indexed.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function AdminSagaSuggestions({
  loaderData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const { formatMoment } = useFormatters();

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <AdminNav current="sagaSuggestions" />
        <h1 className="text-3xl font-bold">
          {t("admin.sagaSuggestions.title")}
        </h1>
        <p className="text-fg-muted mt-2">
          {t("admin.sagaSuggestions.description")}
        </p>

        <StatusRegion
          message={
            loaderData.notice
              ? t(`admin.sagaSuggestions.notices.${loaderData.notice}`)
              : null
          }
        />
        {loaderData.error ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-4 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`admin.sagaSuggestions.errors.${loaderData.error}`)}
          </p>
        ) : null}

        {loaderData.suggestions.length === 0 ? (
          <p className="text-fg-muted mt-6">
            {t("admin.sagaSuggestions.empty")}
          </p>
        ) : (
          <ul className="mt-6 space-y-3">
            {loaderData.suggestions.map((item) => (
              <li
                key={item.id}
                className="border-border bg-surface-raised rounded-md border p-4"
              >
                <p className="text-lg font-semibold break-words">{item.work}</p>
                <p className="text-fg-muted mt-1 flex flex-wrap gap-x-3 text-sm">
                  <span className="break-words">
                    {t("admin.sagaSuggestions.for")}{" "}
                    <a href={item.sagaHref} className={textLinkClass}>
                      {item.saga}
                    </a>
                  </span>
                  <span className="break-words">
                    {t("admin.sagaSuggestions.by", { username: item.username })}
                  </span>
                  <span>{formatMoment(item.createdAt)}</span>
                </p>
                {item.note ? (
                  <p className="mt-2 break-words whitespace-pre-line">
                    {item.note}
                  </p>
                ) : null}
                <p className="mt-2 flex flex-wrap gap-x-4 text-sm">
                  <a href={item.searchHref} className={linkClass}>
                    {t("admin.sagaSuggestions.search")}
                  </a>
                  <a href={item.editHref} className={linkClass}>
                    {t("admin.sagaSuggestions.edit")}
                  </a>
                </p>
                <Form method="post" reloadDocument className="mt-3">
                  <input type="hidden" name="id" value={item.id} />
                  <label
                    htmlFor={`qid-${item.id}`}
                    className="text-sm font-semibold"
                  >
                    {t("admin.sagaSuggestions.qidLabel")}
                  </label>
                  <input
                    id={`qid-${item.id}`}
                    name="qid"
                    type="text"
                    defaultValue={item.qid ?? ""}
                    maxLength={200}
                    className={inputClass}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="submit"
                      name="decision"
                      value="accept"
                      className={primaryButtonClass}
                    >
                      {t("admin.sagaSuggestions.accept")}
                    </button>
                    <button
                      type="submit"
                      name="decision"
                      value="reject"
                      className={dangerButtonClass}
                    >
                      {t("admin.sagaSuggestions.reject")}
                    </button>
                  </div>
                </Form>
              </li>
            ))}
          </ul>
        )}

        <ProfilePagination
          page={loaderData.page}
          hasMore={loaderData.hasMore}
          pathTo={(toPage) => `${back}?page=${toPage}`}
          label={t("admin.sagaSuggestions.title")}
          plain
        />
      </main>
    </ClerkSession>
  );
}
