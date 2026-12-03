import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, useNavigation } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/settings.content";
import { noindexMeta } from "~/lib/meta";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { StatusRegion } from "~/components/StatusRegion";
import { primaryButtonClass, secondaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { setAdultContent } from "~server/db/adult-setting";
import { readFormWithin } from "~server/http/body";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";

// The form has an intent and one checkbox. Anything bigger is not from this page.
const maxFormBytes = 512;

// Turning it on needs the box that confirms the age (ADR-058); turning it off needs nothing.
const formSchema = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("on"), ageConfirmed: z.literal("yes") }),
  z.strictObject({ intent: z.literal("off") }),
]);

type Failure = "invalid_request" | "age_not_confirmed";

const fail = (status: number, error: Failure = "invalid_request") =>
  data({ ok: false as const, error }, { status, headers: privateHeaders });

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  return rootAuthLoader(args, () => ({
    title: t("app.pageTitle", { title: t("settings.content.title") }),
    publishableKey: keys.publishableKey,
    // Read with the session row: no query of its own.
    adultContent: user.adultContent === true,
  }));
}

// Pages and answers that carry a person's data are never kept by a shared cache.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    // A page about one person's account has nothing to show a search engine.
    noindexMeta,
  ];
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to turn adult material on for someone.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large" ? fail(413) : fail(403);
  }

  // The person is the one in the verified session, never a field of the form.
  const user = await requireUser(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `content:${user.id}`,
  );
  if (limited) return limited;

  const form = await readFormWithin(request, maxFormBytes);
  if (!form) return fail(413);
  const parsed = formSchema.safeParse(form);
  if (!parsed.success) {
    // "On" without the box ticked is the one mistake a person can make here: say which.
    return form.intent === "on" && !("ageConfirmed" in form)
      ? fail(400, "age_not_confirmed")
      : fail(400);
  }

  const on = parsed.data.intent === "on";
  await setAdultContent(await getDb(), user.id, on);
  return data({ ok: true as const, on }, { headers: privateHeaders });
}

export default function Content({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  // After a change the answer says the new state; the loader runs again, but this is first.
  const on = actionData?.ok === true ? actionData.on : loaderData.adultContent;
  const error = actionData?.ok === false ? actionData.error : null;
  const outcome = actionData?.ok === true ? actionData : null;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-2xl px-4 py-12">
        <h1 className="text-3xl font-bold">{t("settings.content.title")}</h1>
        {/* A plain link: the settings pages have a security policy of their own (ADR-018). */}
        <p className="mt-4">
          <BackLink to="/settings/profile">
            {t("settings.content.back")}
          </BackLink>
        </p>

        <StatusRegion
          message={
            outcome
              ? t(
                  outcome.on
                    ? "settings.content.result.on"
                    : "settings.content.result.off",
                )
              : null
          }
          messageKey={outcome}
        />
        {error ? (
          <p role="alert" className="text-danger-text mt-3 font-semibold">
            {t(`settings.content.errors.${error}`)}
          </p>
        ) : null}

        <section aria-labelledby="adult-title" className="mt-8">
          <h2 id="adult-title" className="text-xl font-bold">
            {t("settings.content.adult.title")}
          </h2>
          <p className="mt-2 font-semibold">
            {t(
              on
                ? "settings.content.adult.stateOn"
                : "settings.content.adult.stateOff",
            )}
          </p>
          <p className="text-fg-muted mt-2">
            {t("settings.content.adult.what")}
          </p>
          <p className="text-fg-muted mt-2">
            {t("settings.content.adult.never")}
          </p>
          <p className="text-fg-muted mt-2">
            {t("settings.content.adult.others")}
          </p>

          <Form method="post" className="mt-4">
            {on ? (
              <>
                <input type="hidden" name="intent" value="off" />
                <button
                  type="submit"
                  disabled={busy}
                  className={secondaryButtonClass}
                >
                  {t("settings.content.adult.turnOff")}
                </button>
              </>
            ) : (
              <>
                <input type="hidden" name="intent" value="on" />
                <div className="flex items-start gap-2">
                  <input
                    id="age-confirmed"
                    type="checkbox"
                    name="ageConfirmed"
                    value="yes"
                    required
                    className="mt-3 size-4 shrink-0"
                  />
                  <label htmlFor="age-confirmed" className="inline-block py-2">
                    {t("settings.content.adult.confirmAge")}
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className={`${primaryButtonClass} mt-3`}
                >
                  {t("settings.content.adult.turnOn")}
                </button>
              </>
            )}
          </Form>
        </section>
      </main>
    </ClerkSession>
  );
}
