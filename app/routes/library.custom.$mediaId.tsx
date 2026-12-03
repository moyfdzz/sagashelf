import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/library.custom.$mediaId";
import { noindexMeta } from "~/lib/meta";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { ConfirmDialog } from "~/components/ConfirmDialog";
import { CustomFields } from "~/components/custom/CustomFields";
import { dangerButtonClass, linkClass, primaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { asMediaId, runCustomAction } from "~server/custom/actions";
import { customLimits } from "~server/custom/limits";
import { maxCustomFormBytes } from "~server/custom/schema";
import { getOwnCustomEntry } from "~server/db/custom-entries";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const mediaId = asMediaId(args.params.mediaId);
  if (!mediaId) throw data(null, { status: 404 });

  // Somebody else's title and no title at all look the same.
  const entry = await getOwnCustomEntry(await getDb(), user.id, mediaId);
  if (!entry) throw data(null, { status: 404 });

  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });
  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("custom.edit.title") }),
    publishableKey: keys.publishableKey,
    limits: customLimits,
    // Asked by the delete of a title that is still in the library or in a list.
    confirming: params.get("confirm") === "delete",
    entry: {
      mediaId: entry.mediaId,
      state: entry.state,
      inLibrary: entry.inLibrary,
      values: {
        title: entry.title,
        kind: entry.kind,
        year: entry.year === null ? "" : String(entry.year),
        parts: entry.parts === null ? "" : String(entry.parts),
        // Suggested and still waiting, or approved: the box stays ticked. Private or rejected: not.
        suggest: entry.state === "pending" || entry.state === "approved",
      },
    },
  }));
}

const fail = (status: number) =>
  data(
    { error: "invalid_request" as const },
    { status, headers: privateHeaders },
  );

/**
 * Saves or deletes a custom title of the person of the session. The checks come first and in this
 * order: the size and the `Origin`, who is writing, the rate limit, and then the form. The work is
 * in `runCustomAction`.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to change somebody's title.
  const unsafe = checkWrite(request, maxCustomFormBytes);
  if (unsafe) return fail(unsafe === "too_large" ? 413 : 403);

  const user = await requireUser(args);
  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `custom:${user.id}`,
  );
  if (limited) return limited;

  const mediaId = asMediaId(args.params.mediaId);
  if (!mediaId) return fail(404);

  const fields = await readFormWithin(request, maxCustomFormBytes);
  if (!fields) return fail(413);
  const result = await runCustomAction(await getDb(), user.id, mediaId, fields);
  if (result.ok) return redirect(result.to, { status: 303 });
  return data(
    { error: result.error, values: result.values },
    { status: result.status, headers: privateHeaders },
  );
}

// A page with a person's things is never kept by a shared cache, and not indexed.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function EditCustomTitle({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const { entry, limits } = loaderData;
  const error = actionData && "error" in actionData ? actionData.error : null;
  const values =
    actionData && "values" in actionData ? actionData.values : entry.values;
  const here = `/library/custom/${entry.mediaId}`;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <p>
          {/* A page of the session: a plain anchor (ADR-018). */}
          <BackLink to="/library/custom">{t("custom.back")}</BackLink>
        </p>
        <h1 className="mt-4 text-3xl font-bold">{t("custom.edit.title")}</h1>
        <p className="text-fg-muted mt-2 font-semibold">
          {t(`custom.state.${entry.state}`)}
        </p>
        {entry.inLibrary ? (
          <p className="mt-2">
            <a href={`/library/${entry.mediaId}`} className={linkClass}>
              {t("custom.libraryLink")}
            </a>
          </p>
        ) : (
          // A title taken out of the library can be put back (SAG-19).
          <Form method="post" reloadDocument className="mt-2">
            <input type="hidden" name="intent" value="track" />
            <button type="submit" className={linkClass}>
              {t("custom.track")}
            </button>
          </Form>
        )}

        <Form method="post" reloadDocument className="mt-6 space-y-6">
          <input type="hidden" name="intent" value="save" />
          <CustomFields
            values={values}
            limits={limits}
            invalid={error === "invalid_request"}
          />
          {error ? (
            <p role="alert" className="text-danger-text text-sm font-semibold">
              {t(`custom.errors.${error}`, {
                max: limits.maxEntries,
                minYear: limits.minYear,
                maxYear: limits.maxYear,
                maxParts: limits.maxParts,
              })}
            </p>
          ) : null}
          <button type="submit" className={primaryButtonClass}>
            {t("custom.edit.submit")}
          </button>
        </Form>

        <Form method="post" reloadDocument className="mt-10">
          <input type="hidden" name="intent" value="delete" />
          <button type="submit" className={dangerButtonClass}>
            {t("custom.edit.delete")}
          </button>
        </Form>

        {loaderData.confirming ? (
          <ConfirmDialog
            title={t("custom.confirm.title")}
            message={t("custom.confirm.body")}
            cancelHref={here}
            cancelLabel={t("custom.confirm.no")}
          >
            <Form method="post" action={here} reloadDocument>
              <input type="hidden" name="intent" value="delete" />
              <input type="hidden" name="confirmed" value="yes" />
              <button type="submit" className={dangerButtonClass}>
                {t("custom.confirm.yes")}
              </button>
            </Form>
          </ConfirmDialog>
        ) : null}
      </main>
    </ClerkSession>
  );
}
