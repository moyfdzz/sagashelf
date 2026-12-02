import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/admin.sagas";
import { noindexMeta } from "~/lib/meta";
import { AdminNav } from "~/components/AdminNav";
import { ClerkSession } from "~/components/ClerkSession";
import { SagaAdminRow } from "~/components/SagaAdminRow";
import { StatusRegion } from "~/components/StatusRegion";
import { getInstance } from "~/middleware/i18next";
import { readAdminWrite } from "~server/auth/admin-write";
import { requireRole } from "~server/auth/require";
import {
  createSaga,
  deleteSaga,
  listSagasForAdmin,
  setSagaStatus,
} from "~server/db/sagas-admin";
import { slugify } from "~server/media/slug";
import {
  asAdminError,
  asAdminNotice,
  asSagaId,
  asSagaRowAction,
  maxAdminFormBytes,
  sagaListActionSchema,
} from "~server/sagas/admin-schema";
import { getClerkKeys, getDb } from "~server/runtime-env";
import { inputClass, primaryButtonClass } from "~/lib/ui";
import { privateRouteHeaders } from "~server/http/cache";

export async function loader(args: Route.LoaderArgs) {
  await requireRole(args, "admin");
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  const sagas = await listSagasForAdmin(await getDb());
  // The row action being confirmed (SAG-312): only for a saga of the list, and publishing only for
  // a draft, so an old address does not offer to publish a published saga again.
  const confirmId = asSagaId(params.get("confirm"));
  const confirmAction = asSagaRowAction(params.get("do"));
  const confirmed = sagas.find((saga) => saga.id === confirmId);
  const confirm =
    confirmed &&
    confirmAction &&
    (confirmAction === "delete" || confirmed.status === "draft")
      ? { id: confirmed.id, action: confirmAction }
      : null;
  // Adds Clerk's state for this page, so Clerk's script can renew the session (ClerkSession).
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("admin.sagas.title") }),
    publishableKey: keys.publishableKey,
    error: asAdminError(params.get("error")),
    notice: asAdminNotice(params.get("notice")),
    confirm,
    sagas,
  }));
}

const back = (query: string) =>
  redirect(`/admin/sagas?${query}`, { status: 303 });

/**
 * Creates a draft that only an administrator sees and opens it to add its works, or publishes or
 * deletes the saga of a row after its confirmation (SAG-312) and goes back to the list saying how it
 * went. The person is the administrator of the session.
 */
export async function action(args: Route.ActionArgs) {
  const { user, form } = await readAdminWrite(args, "sagas", maxAdminFormBytes);
  const parsed = sagaListActionSchema.safeParse(form);
  if (!parsed.success) return back("error=invalid_request");
  const db = await getDb();
  if (parsed.data.intent === "publish") {
    const published = await setSagaStatus(
      db,
      parsed.data.id,
      "published",
      user.id,
    );
    return back(published ? "notice=published" : "error=not_found");
  }
  if (parsed.data.intent === "delete") {
    const deleted = await deleteSaga(db, parsed.data.id, user.id);
    return back(deleted ? "notice=deleted" : "error=not_found");
  }
  const { titleEs, titleEn } = parsed.data;
  const id = await createSaga(db, {
    // The address comes from the English name and does not change afterwards.
    slug: slugify(titleEn),
    titles: { es: titleEs, en: titleEn },
    actorId: user.id,
  });
  return id
    ? redirect(`/admin/sagas/${id}`, { status: 303 })
    : back("error=slug_taken");
}

// A page with an administrator's work is never kept by a shared cache, and not indexed.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function AdminSagas({ loaderData }: Route.ComponentProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("en") ? "en" : "es";

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <AdminNav current="sagas" />
        <h1 className="text-3xl font-bold">{t("admin.sagas.title")}</h1>
        <p className="text-fg-muted mt-2">{t("admin.sagas.description")}</p>

        <StatusRegion
          message={
            loaderData.notice
              ? t(`admin.sagas.notices.${loaderData.notice}`)
              : null
          }
        />

        {loaderData.error ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-4 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`admin.errors.${loaderData.error}`)}
          </p>
        ) : null}

        <section aria-labelledby="admin-sagas-create" className="mt-8">
          <h2 id="admin-sagas-create" className="text-xl font-semibold">
            {t("admin.sagas.create.title")}
          </h2>
          <Form method="post" className="mt-3 grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="intent" value="create" />
            <label className="block">
              <span className="font-semibold">
                {t("admin.sagas.create.titleEs")}
              </span>
              <input
                name="titleEs"
                required
                maxLength={80}
                className={inputClass}
              />
            </label>
            <label className="block">
              <span className="font-semibold">
                {t("admin.sagas.create.titleEn")}
              </span>
              <input
                name="titleEn"
                required
                maxLength={80}
                className={inputClass}
              />
            </label>
            <p className="text-fg-muted text-sm sm:col-span-2">
              {t("admin.sagas.create.hint")}
            </p>
            <div className="sm:col-span-2">
              <button type="submit" className={primaryButtonClass}>
                {t("admin.sagas.create.submit")}
              </button>
            </div>
          </Form>
        </section>

        <section aria-labelledby="admin-sagas-list" className="mt-10">
          <h2 id="admin-sagas-list" className="text-xl font-semibold">
            {t("admin.sagas.list.title")}
          </h2>
          {loaderData.sagas.length === 0 ? (
            <p className="text-fg-muted mt-2">{t("admin.sagas.list.empty")}</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {loaderData.sagas.map((saga) => (
                <SagaAdminRow
                  key={saga.id}
                  saga={saga}
                  lang={lang}
                  confirming={
                    loaderData.confirm?.id === saga.id
                      ? loaderData.confirm.action
                      : null
                  }
                />
              ))}
            </ul>
          )}
        </section>
      </main>
    </ClerkSession>
  );
}
