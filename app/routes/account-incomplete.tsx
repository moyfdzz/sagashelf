import { createClerkClient } from "@clerk/backend";
import { useTranslation } from "react-i18next";
import { data, Form, redirect, redirectDocument } from "react-router";

import type { Route } from "./+types/account-incomplete";
import { noindexMeta } from "~/lib/meta";
import { contactEmail } from "~/lib/legal";
import {
  inputClass,
  linkClass,
  primaryButtonClass,
  textLinkClass,
  wrappingSecondaryLinkClass,
} from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { usernameChangeSchema } from "~server/account/username-schema";
import { requireClerkSession } from "~server/auth/require";
import {
  accountSetupOf,
  usernameInUse,
  type AccountSetup,
} from "~server/db/account-setup";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";

const maxFormBytes = 1024;

// Its own address. `incompletePath` of `server/auth/require.ts` is the same; the page cannot import
// it, since the component would bring server code to the browser.
const here = "/account-incomplete";

type ErrorCode =
  "invalid" | "unavailable" | "refused" | "failed" | "invalid_request";

/** The states where a new username finishes the account, and so the only ones with the form. */
const fixedByAName = (state: AccountSetup) =>
  state === "username" || state === "taken";

/**
 * What Clerk's refusal of a name means. `form_identifier_exists` is a name another Clerk account
 * has; any other 422 is one of Clerk's own rules, which can be stricter than ours (a longer minimum
 * set in its dashboard), so the person is not told the name is somebody else's.
 */
function clerkRefusal(error: unknown): ErrorCode | null {
  const { status, errors } = error as {
    status?: number;
    errors?: { code?: string }[];
  };
  if (status !== 422) return null;
  return errors?.[0]?.code === "form_identifier_exists"
    ? "unavailable"
    : "refused";
}

const fail = (error: ErrorCode, status: number) =>
  data({ error }, { status, headers: privateHeaders });

/**
 * Where a person signed in to Clerk with no account here lands (SAG-317, ADR-003): the webhook
 * refused the account, has not mirrored it yet, or it was erased. The page says which, in general
 * terms, and only to the person it is about: the state is read by the Clerk id of the session.
 */
export async function loader(args: Route.LoaderArgs) {
  const clerkId = await requireClerkSession(args);
  const state = await accountSetupOf(await getDb(), clerkId);
  // The webhook arrived meanwhile: nothing left to finish.
  if (state === "ready") throw redirectDocument("/library");

  const { t } = getInstance(args.context);
  return {
    title: t("app.pageTitle", { title: t("accountIncomplete.title") }),
    state,
    sent: new URL(args.request.url).searchParams.get("sent") === "1",
  };
}

/**
 * Sets the username in Clerk, which sends `user.updated`; the webhook then mirrors the account
 * with the same rules as a sign-up. The checks come first, in the order of every write: the size
 * and the `Origin`, the session, the rate limit, then the form.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;

  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe)
    return fail("invalid_request", unsafe === "too_large" ? 413 : 403);

  const clerkId = await requireClerkSession(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `finish-account:${clerkId}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxFormBytes);
  if (!fields) return fail("invalid_request", 413);
  const parsed = usernameChangeSchema.safeParse(fields);
  if (!parsed.success) {
    const reserved = parsed.error.issues.some(
      (issue) => issue.message === "username_reserved",
    );
    return reserved ? fail("unavailable", 409) : fail("invalid", 400);
  }
  const { username } = parsed.data;

  const db = await getDb();
  // Only a person whose account was refused for its username may set a name this way: anyone else
  // has the settings, with its 30 days between changes, or a reason a name does not fix.
  const state = await accountSetupOf(db, clerkId);
  if (state === "ready") throw redirectDocument("/library");
  if (!fixedByAName(state)) return fail("invalid_request", 403);
  if (await usernameInUse(db, username)) return fail("unavailable", 409);

  const keys = getClerkKeys();
  if (!keys) return fail("failed", 503);
  try {
    await createClerkClient({
      secretKey: keys.secretKey,
      publishableKey: keys.publishableKey,
    }).users.updateUser(clerkId, { username });
  } catch (error) {
    const refusal = clerkRefusal(error);
    console.error(
      refusal
        ? "finish account: Clerk refused the name"
        : "finish account: Clerk failed",
      (error as Error).name,
    );
    return refusal ? fail(refusal, 409) : fail("failed", 502);
  }
  return redirect(`${here}?sent=1`, 303);
}

// The page is about the person who reads it, and the answer to a form is never kept.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function AccountIncomplete({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const { state } = loaderData;
  // "Sent" only where a name was what was missing: a state a name does not fix says what it is.
  const sent = loaderData.sent && fixedByAName(state);
  const error = actionData && "error" in actionData ? actionData.error : null;
  const canChoose = !sent && fixedByAName(state);

  return (
    <main className="container mx-auto max-w-2xl px-4 py-12">
      <h1 className="text-3xl font-bold">{t("accountIncomplete.title")}</h1>

      {sent || state === "pending" ? (
        <>
          <p className="mt-4">
            {t(sent ? "accountIncomplete.sent" : "accountIncomplete.pending")}
          </p>
          <p className="mt-4">
            <a href={here} className={linkClass}>
              {t("accountIncomplete.retry")}
            </a>
          </p>
        </>
      ) : (
        <p className="mt-4">{t(`accountIncomplete.${state}`)}</p>
      )}

      {canChoose ? (
        <Form method="post" reloadDocument className="mt-6 space-y-4">
          {state === "taken" ? (
            <p>{t("accountIncomplete.takenEmail")}</p>
          ) : null}
          <div>
            <label htmlFor="username" className="font-semibold">
              {t("accountIncomplete.usernameLabel")}
            </label>
            <input
              id="username"
              name="username"
              type="text"
              required
              minLength={3}
              maxLength={30}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="username-hint"
              aria-invalid={error ? true : undefined}
              className={inputClass}
            />
            <p id="username-hint" className="text-fg-muted mt-1 text-sm">
              {t("accountIncomplete.usernameHint")}
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-danger-text text-sm font-semibold">
              {t(`accountIncomplete.errors.${error}`)}
            </p>
          ) : null}
          <button type="submit" className={primaryButtonClass}>
            {t("accountIncomplete.submit")}
          </button>
        </Form>
      ) : null}

      <p className="mt-6">
        {t("accountIncomplete.contact")}{" "}
        <a href={`mailto:${contactEmail}`} className={textLinkClass}>
          {contactEmail}
        </a>
      </p>
      <p className="mt-8">
        <a href="/sign-out" className={wrappingSecondaryLinkClass}>
          {t("accountIncomplete.signOut")}
        </a>
      </p>
    </main>
  );
}
