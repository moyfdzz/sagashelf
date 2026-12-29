import { rootAuthLoader } from "@clerk/react-router/server";
import { useTranslation } from "react-i18next";
import { data, Form, useNavigation } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/settings.import-reviews";
import { noindexMeta } from "~/lib/meta";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { inputClass, primaryButtonClass } from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { nextReviewImportAt } from "~server/db/review-import";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { rateLimit } from "~server/rate-limit";
import {
  parseReviewFile,
  type ReviewParseError,
  type SkippedReview,
} from "~server/reviews/import-file";
import {
  maxReviewImportBytes,
  maxReviewsPerImport,
} from "~server/reviews/import-limits";
import { previewReviewImport, runReviewImport } from "~server/reviews/import";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";

// The file, or the file again when the person confirms, plus a few short fields.
const maxFormBytes = maxReviewImportBytes + 16 * 1024;

// Each code has its text in app/locales, under settings.importReviews.errors.
type ErrorCode =
  ReviewParseError | "file_missing" | "file_too_large" | "too_soon" | "generic";

const formSchema = z.strictObject({
  intent: z.enum(["preview", "confirm"]),
  file: z.instanceof(File).optional(),
  payload: z.string().optional(),
  keepVisibility: z.literal("on").optional(),
});

/** Whole hours until the next import may run (at least 1), or null when it may run now. */
const hoursUntil = (iso: string | null): number | null =>
  iso === null
    ? null
    : Math.max(1, Math.ceil((Date.parse(iso) - Date.now()) / 3_600_000));

const fail = (
  error: ErrorCode,
  status = 400,
  waitHours: number | null = null,
) =>
  data(
    { ok: false as const, error, waitHours },
    { status, headers: privateHeaders },
  );

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const next = await nextReviewImportAt(await getDb(), user.id);
  // Adds Clerk's state for this page, so Clerk's script can renew the session (ClerkSession).
  return rootAuthLoader(args, () => ({
    title: t("settings.importReviews.title"),
    publishableKey: keys.publishableKey,
    waitHours: hoursUntil(next?.toISOString() ?? null),
  }));
}

export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    // A page about one person's account has nothing to show a search engine.
    noindexMeta,
  ];
}

/**
 * Reads a file of reviews and shows what an import would do, or imports it (SAG-270, ADR-063).
 * The file is read again at every step: nothing from the preview is trusted.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to write reviews for someone.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? fail("file_too_large", 413)
      : fail("generic", 403);
  }

  // The person is the one in the verified session, never something that is in the file.
  const user = await requireUser(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `import-reviews:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxFormBytes);
  if (!fields) return fail("file_too_large", 413);
  const parsedForm = formSchema.safeParse(fields);
  if (!parsedForm.success) return fail("generic");
  const form = parsedForm.data;

  let text: string;
  if (form.intent === "preview") {
    if (!form.file || form.file.size === 0) return fail("file_missing");
    if (form.file.size > maxReviewImportBytes) {
      return fail("file_too_large", 413);
    }
    text = await form.file.text();
  } else {
    if (form.payload === undefined) return fail("file_missing");
    text = form.payload;
  }

  const parsed = parseReviewFile(text);
  if (!parsed.ok) return fail(parsed.error);

  const db = await getDb();
  if (form.intent === "preview") {
    const preview = await previewReviewImport(db, user.id, parsed.value);
    return data(
      {
        ok: true as const,
        step: "preview" as const,
        preview,
        waitHours: hoursUntil(preview.nextAt),
        payload: text,
      },
      { headers: privateHeaders },
    );
  }
  const result = await runReviewImport(
    db,
    user.id,
    parsed.value,
    form.keepVisibility === "on",
  );
  if (result.status === "too_soon") {
    return fail("too_soon", 429, hoursUntil(result.nextAt));
  }
  return data(
    { ok: true as const, step: "done" as const, result },
    { headers: privateHeaders },
  );
}

/** Up to this many reviews left out are shown open; more fold up behind their count. */
const skippedOpenUpTo = 10;

function SkippedList({ skipped }: { skipped: SkippedReview[] }) {
  const { t } = useTranslation();
  if (skipped.length === 0) return null;
  return (
    <details className="mt-4" open={skipped.length <= skippedOpenUpTo}>
      <summary className="min-h-10 cursor-pointer py-2 font-semibold">
        <h3 className="inline">
          {t("settings.importReviews.skippedTitle", { count: skipped.length })}
        </h3>
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-6">
        {skipped.map((item, index) => (
          <li key={index} className="break-words">
            {t("settings.importReviews.skippedLine", {
              title: item.title || t("settings.importReviews.untitled"),
              reason: t(`settings.importReviews.reasons.${item.reason}`),
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function SettingsImportReviews({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  // The hours are counted by the server, so the page and the browser print the same text.
  const waitHours =
    actionData?.ok === false
      ? actionData.waitHours
      : actionData?.ok === true && actionData.step === "preview"
        ? actionData.waitHours
        : loaderData.waitHours;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-2xl px-4 py-10">
        <p>
          {/* A plain link: the settings page has its own security policy, which only a new
              document gets. */}
          <BackLink to="/settings/profile#data">
            {t("settings.importReviews.back")}
          </BackLink>
        </p>
        <h1 className="mt-4 text-3xl font-bold">
          {t("settings.importReviews.title")}
        </h1>
        <p className="text-fg-muted mt-2">
          {t("settings.importReviews.description")}
        </p>
        <p className="text-fg-muted mt-2">
          {t("settings.importReviews.rules", {
            max: maxReviewsPerImport,
          })}
        </p>

        {actionData?.ok === false ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-6 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`settings.importReviews.errors.${actionData.error}`, {
              max: maxReviewsPerImport,
              mb: maxReviewImportBytes / (1024 * 1024),
            })}
          </p>
        ) : null}

        {waitHours !== null &&
        actionData?.ok !== false &&
        !(actionData?.ok === true && actionData.step === "done") ? (
          <p className="mt-6">
            {t("settings.importReviews.waitHours", { count: waitHours })}
          </p>
        ) : null}

        {actionData?.ok === true && actionData.step === "done" ? (
          <section className="mt-8" role="status">
            <h2 className="text-xl font-semibold">
              {t("settings.importReviews.done.title")}
            </h2>
            <p className="mt-2">
              {t("settings.importReviews.done.imported", {
                count: actionData.result.imported,
              })}
            </p>
            <SkippedList skipped={actionData.result.skipped} />
          </section>
        ) : null}

        {actionData?.ok === true && actionData.step === "preview" ? (
          <section className="mt-8">
            <h2 className="text-xl font-semibold">
              {t("settings.importReviews.preview.title")}
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-6">
              <li>
                {t("settings.importReviews.preview.add", {
                  count: actionData.preview.add,
                })}
              </li>
              {actionData.preview.shared.public > 0 ? (
                <li>
                  {t("settings.importReviews.preview.sharedPublic", {
                    count: actionData.preview.shared.public,
                  })}
                </li>
              ) : null}
              {actionData.preview.shared.friends > 0 ? (
                <li>
                  {t("settings.importReviews.preview.sharedFriends", {
                    count: actionData.preview.shared.friends,
                  })}
                </li>
              ) : null}
            </ul>
            <SkippedList skipped={actionData.preview.skipped} />
            {actionData.preview.add > 0 && actionData.waitHours === null ? (
              <Form
                method="post"
                encType="multipart/form-data"
                className="mt-6 space-y-4"
              >
                {/* Multipart, like the first step: URL-encoded, the text of the file sent again
                    could be two or three times its size and pass the limit the file passed. */}
                <input type="hidden" name="intent" value="confirm" />
                <input
                  type="hidden"
                  name="payload"
                  value={actionData.payload}
                />
                <div className="flex items-start gap-3 [overflow-wrap:anywhere]">
                  <input
                    id="keepVisibility"
                    name="keepVisibility"
                    type="checkbox"
                    className="mt-3 h-5 w-5 shrink-0"
                    aria-describedby="keepVisibility-hint"
                  />
                  <div>
                    <label
                      htmlFor="keepVisibility"
                      className="inline-block py-2 font-semibold"
                    >
                      {t("settings.importReviews.keepVisibility")}
                    </label>
                    <p
                      id="keepVisibility-hint"
                      className="text-fg-muted text-sm"
                    >
                      {t("settings.importReviews.keepVisibilityHint")}
                    </p>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className={primaryButtonClass}
                >
                  {busy
                    ? t("settings.importReviews.importing")
                    : t("settings.importReviews.confirm")}
                </button>
              </Form>
            ) : null}
          </section>
        ) : null}

        <Form
          method="post"
          encType="multipart/form-data"
          className="mt-8 space-y-4"
        >
          <input type="hidden" name="intent" value="preview" />
          <div>
            <label htmlFor="file" className="font-semibold">
              {t("settings.importReviews.file")}
            </label>
            <input
              id="file"
              name="file"
              type="file"
              accept="application/json,.json"
              required
              aria-describedby="file-hint"
              className={inputClass}
            />
            <p id="file-hint" className="text-fg-muted mt-1 text-sm">
              {t("settings.importReviews.fileHint", {
                max: maxReviewsPerImport,
                mb: maxReviewImportBytes / (1024 * 1024),
              })}
            </p>
          </div>
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy
              ? t("settings.importReviews.previewing")
              : t("settings.importReviews.previewButton")}
          </button>
        </Form>
      </main>
    </ClerkSession>
  );
}
