import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/library.custom.new";
import { noindexMeta } from "~/lib/meta";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import {
  CustomFields,
  type CustomValues,
} from "~/components/custom/CustomFields";
import { primaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { runCreateCustom } from "~server/custom/actions";
import { customLimits } from "~server/custom/limits";
import { maxCustomFormBytes } from "~server/custom/schema";
import { countOwnCustomEntries } from "~server/db/custom-entries";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";

const noValues: CustomValues = {
  title: "",
  kind: "",
  year: "",
  parts: "",
  suggest: false,
};

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const made = await countOwnCustomEntries(await getDb(), user.id);
  const { t } = getInstance(args.context);
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("custom.new.title") }),
    publishableKey: keys.publishableKey,
    atLimit: made >= customLimits.maxEntries,
    limits: customLimits,
  }));
}

const fail = (status: number) =>
  data(
    { error: "invalid_request" as const },
    { status, headers: privateHeaders },
  );

/**
 * Adds a custom title for the person of the session and goes back to their titles. The checks come
 * first and in this order: the size and the `Origin`, who is writing, the rate limit, and then the
 * form. A form that was refused comes back with what was written. The work is in `runCreateCustom`.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to add a title in somebody's name.
  const unsafe = checkWrite(request, maxCustomFormBytes);
  if (unsafe) return fail(unsafe === "too_large" ? 413 : 403);

  const user = await requireUser(args);
  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `custom:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxCustomFormBytes);
  if (!fields) return fail(413);
  const result = await runCreateCustom(await getDb(), user.id, fields);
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

export default function NewCustomTitle({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const { limits } = loaderData;
  const error = actionData && "error" in actionData ? actionData.error : null;
  const values =
    actionData && "values" in actionData ? actionData.values : noValues;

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
        <h1 className="mt-4 text-3xl font-bold">{t("custom.new.title")}</h1>
        <p className="text-fg-muted mt-2">{t("custom.intro")}</p>

        {loaderData.atLimit ? (
          <p
            role="status"
            className="border-input-edge bg-surface mt-6 rounded-md border px-4 py-3 font-semibold"
          >
            {t("custom.errors.limit", { max: limits.maxEntries })}
          </p>
        ) : (
          <Form method="post" reloadDocument className="mt-6 space-y-6">
            <CustomFields
              values={values}
              limits={limits}
              invalid={error === "invalid_request"}
            />
            {error ? (
              <p
                role="alert"
                className="text-danger-text text-sm font-semibold"
              >
                {t(`custom.errors.${error}`, {
                  max: limits.maxEntries,
                  minYear: limits.minYear,
                  maxYear: limits.maxYear,
                  maxParts: limits.maxParts,
                })}
              </p>
            ) : null}
            <button type="submit" className={primaryButtonClass}>
              {t("custom.new.submit")}
            </button>
          </Form>
        )}
      </main>
    </ClerkSession>
  );
}
