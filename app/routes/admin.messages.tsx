import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, redirect } from "react-router";

import type { Route } from "./+types/admin.messages";
import { noindexMeta } from "~/lib/meta";
import { AdminNav } from "~/components/AdminNav";
import { ClerkSession } from "~/components/ClerkSession";
import { StatusRegion } from "~/components/StatusRegion";
import { ProfilePagination } from "~/components/ProfilePagination";
import { MessageCard } from "~/components/contact/MessageCard";
import { messagesPath } from "~/lib/messages-path";
import { getInstance } from "~/middleware/i18next";
import { isContactKind } from "~server/account/contact-values";
import { readAdminWrite } from "~server/auth/admin-write";
import { requireRole } from "~server/auth/require";
import {
  contactLastPage,
  listContactMessages,
} from "~server/db/contact-messages";
import {
  asMessageError,
  asMessageId,
  asMessageNotice,
  maxMessagesFormBytes,
  messageActionSchema,
  pageOfForm,
  runMessageAction,
} from "~server/contact/messages-panel";
import { privateRouteHeaders } from "~server/http/cache";
import { pageParam } from "~server/http/page-param";
import { getClerkKeys, getDb } from "~server/runtime-env";

export async function loader(args: Route.LoaderArgs) {
  await requireRole(args, "admin");
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  // The messages come a page at a time (SAG-201).
  const page = pageParam(args.request, contactLastPage);
  const { messages, hasMore, newCount } = await listContactMessages(
    await getDb(),
    page,
  );
  const confirmId = asMessageId(params.get("confirm"));
  // New messages come first, so the one to delete can be pushed to the next page meanwhile.
  const moved =
    confirmId !== null && !messages.some((message) => message.id === confirmId);
  // Adds Clerk's state for this page, so Clerk's script can renew the session (ClerkSession).
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("admin.messages.title") }),
    publishableKey: keys.publishableKey,
    notice: asMessageNotice(params.get("notice")),
    error: moved ? "moved" : asMessageError(params.get("error")),
    // The message whose deleting is being confirmed, if the address names one.
    confirmId,
    page,
    // The last page that can be asked for offers no next one, which would load it again.
    hasMore: hasMore && page < contactLastPage,
    newCount,
    messages: messages.flatMap((message) =>
      isContactKind(message.kind)
        ? [
            {
              id: message.id,
              kind: message.kind,
              body: message.body,
              replyEmail: message.replyEmail,
              status: message.status,
              username: message.username,
              createdAt: message.createdAt.getTime(),
            },
          ]
        : [],
    ),
  }));
}

/**
 * Does what the administrator asked, as the administrator of the session, and goes back to the
 * list saying how it went. The work is in `runMessageAction`.
 */
export async function action(args: Route.ActionArgs) {
  const { user, form } = await readAdminWrite(
    args,
    "messages",
    maxMessagesFormBytes,
  );
  const parsed = messageActionSchema.safeParse(form);
  if (!parsed.success) {
    return redirect(
      messagesPath(pageOfForm(form.page), "error=invalid_request"),
      { status: 303 },
    );
  }
  const { page = 1, ...work } = parsed.data;
  const result = await runMessageAction(await getDb(), user.id, work);
  // Back to the page the form was on (SAG-201).
  return redirect(messagesPath(page, result), { status: 303 });
}

// A page with an administrator's work is never kept by a shared cache, and not indexed.
export const headers = privateRouteHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function AdminMessages({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <AdminNav current="messages" />
        <h1 className="text-3xl font-bold">{t("admin.messages.title")}</h1>
        <p className="text-fg-muted mt-2">{t("admin.messages.description")}</p>
        <p className="mt-2 font-semibold">
          {t("admin.messages.newCount", { count: loaderData.newCount })}
        </p>

        <StatusRegion
          message={
            loaderData.notice
              ? t(`admin.messages.notices.${loaderData.notice}`)
              : null
          }
        />
        {loaderData.error ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-4 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`admin.messages.errors.${loaderData.error}`)}
          </p>
        ) : null}

        {loaderData.messages.length === 0 ? (
          <p className="text-fg-muted mt-6">
            {/* A page past the last one (messages deleted meanwhile) is not the empty list. */}
            {loaderData.page > 1
              ? t("admin.messages.emptyPage")
              : t("admin.messages.empty")}
          </p>
        ) : (
          <ul className="mt-6 space-y-3">
            {loaderData.messages.map((message) => (
              <MessageCard
                key={message.id}
                message={message}
                page={loaderData.page}
                confirming={loaderData.confirmId === message.id}
              />
            ))}
          </ul>
        )}
        {/* A page past the last one still offers the way back. */}
        <ProfilePagination
          page={loaderData.page}
          hasMore={loaderData.hasMore}
          pathTo={(toPage) => messagesPath(toPage)}
          label={t("admin.messages.pagination")}
        />
      </main>
    </ClerkSession>
  );
}
