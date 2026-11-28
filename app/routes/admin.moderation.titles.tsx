import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/admin.moderation.titles";
import { AdminNav } from "~/components/AdminNav";
import { ClerkSession } from "~/components/ClerkSession";
import { ProfilePagination } from "~/components/ProfilePagination";
import { StatusRegion } from "~/components/StatusRegion";
import { useFormatters } from "~/lib/format";
import { dangerButtonClass, primaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { readAdminWrite } from "~server/auth/admin-write";
import { requireRole } from "~server/auth/require";
import {
  asCustomDecisionError,
  asCustomDecisionNotice,
  customDecisionSchema,
  maxCustomDecisionBytes,
} from "~server/custom/schema";
import {
  customQueuePageSize,
  decideCustomEntry,
  listPendingCustomEntries,
} from "~server/db/custom-moderation";
import { maxPage } from "~server/db/people-lists";
import { privateRouteHeaders } from "~server/http/cache";
import { pageParam } from "~server/http/page-param";
import { getClerkKeys, getDb } from "~server/runtime-env";

const back = "/admin/moderation/titles";

export async function loader(args: Route.LoaderArgs) {
  await requireRole(args, "admin");
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  const page = pageParam(args.request, maxPage);
  // One row more than a page tells whether there is a next one.
  const rows = await listPendingCustomEntries(
    await getDb(),
    customQueuePageSize + 1,
    (page - 1) * customQueuePageSize,
  );
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("admin.customTitles.title") }),
    publishableKey: keys.publishableKey,
    notice: asCustomDecisionNotice(params.get("notice")),
    error: asCustomDecisionError(params.get("error")),
    page,
    hasMore: rows.length > customQueuePageSize,
    titles: rows.slice(0, customQueuePageSize).map((row) => ({
      mediaId: row.mediaId,
      title: row.title,
      kind: row.kind,
      year: row.year,
      username: row.username,
      createdAt: row.createdAt.getTime(),
      version: row.version,
    })),
  }));
}

/**
 * Approves or rejects a suggested title, as the administrator of the session, and goes back to the
 * queue saying how it went. A title its owner changed after the page was drawn is not decided.
 */
export async function action(args: Route.ActionArgs) {
  const { user, form } = await readAdminWrite(
    args,
    "moderation",
    maxCustomDecisionBytes,
  );
  const parsed = customDecisionSchema.safeParse(form);
  if (!parsed.success) {
    return redirect(`${back}?error=invalid_request`, { status: 303 });
  }
  const { mediaId, version, decision } = parsed.data;
  const done = await decideCustomEntry(
    await getDb(),
    user.id,
    mediaId,
    version,
    decision,
  );
  const outcome = done
    ? `notice=${decision === "approve" ? "approved" : "rejected"}`
    : "error=changed";
  return redirect(`${back}?${outcome}`, { status: 303 });
}

// A page with an administrator's work is never kept by a shared cache, and not indexed.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    { name: "robots", content: "noindex, nofollow" },
  ];
}

export default function AdminCustomTitles({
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
        <AdminNav current="titles" />
        <h1 className="text-3xl font-bold">{t("admin.customTitles.title")}</h1>
        <p className="text-fg-muted mt-2">
          {t("admin.customTitles.description")}
        </p>

        <StatusRegion
          message={
            loaderData.notice
              ? t(`admin.customTitles.notices.${loaderData.notice}`)
              : null
          }
        />
        {loaderData.error ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-4 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`admin.customTitles.errors.${loaderData.error}`)}
          </p>
        ) : null}

        {loaderData.titles.length === 0 ? (
          <p className="text-fg-muted mt-6">{t("admin.customTitles.empty")}</p>
        ) : (
          <ul className="mt-6 space-y-3">
            {loaderData.titles.map((item) => (
              <li
                key={item.mediaId}
                className="border-border bg-surface-raised rounded-md border p-4"
              >
                <p className="text-lg font-semibold break-words">
                  {item.title}
                </p>
                <p className="text-fg-muted mt-1 flex flex-wrap gap-x-3 text-sm">
                  <span className="font-semibold">
                    {t(`media.kinds.${item.kind}`)}
                    {item.year
                      ? ` ${t("search.year", { year: item.year })}`
                      : ""}
                  </span>
                  <span className="break-words">
                    {t("admin.customTitles.by", { username: item.username })}
                  </span>
                  <span>{formatMoment(item.createdAt)}</span>
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["approve", "reject"] as const).map((decision) => (
                    <Form key={decision} method="post" reloadDocument>
                      <input
                        type="hidden"
                        name="mediaId"
                        value={item.mediaId}
                      />
                      <input
                        type="hidden"
                        name="version"
                        value={item.version}
                      />
                      <input type="hidden" name="decision" value={decision} />
                      <button
                        type="submit"
                        className={
                          decision === "approve"
                            ? primaryButtonClass
                            : dangerButtonClass
                        }
                      >
                        {t(`admin.customTitles.${decision}`)}
                      </button>
                    </Form>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}

        <ProfilePagination
          page={loaderData.page}
          hasMore={loaderData.hasMore}
          pathTo={(toPage) => `${back}?page=${toPage}`}
          label={t("admin.customTitles.title")}
          plain
        />
      </main>
    </ClerkSession>
  );
}
