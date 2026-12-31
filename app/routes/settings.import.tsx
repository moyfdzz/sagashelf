import { rootAuthLoader } from "@clerk/react-router/server";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { data, Form, useNavigation, useSubmit } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/settings.import";
import { noindexMeta } from "~/lib/meta";
import { withSmallerFile } from "~/lib/simkl-slim";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { MeterBar } from "~/components/Progress";
import { ProfilePagination } from "~/components/ProfilePagination";
import {
  inputClass,
  primaryButtonClass,
  linkClass,
  secondaryLinkClass,
} from "~/lib/ui";
import { getInstance, getLocale } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { readFormWithin, withLineFeeds } from "~server/http/body";
import { latestImportProgress, skippedShown } from "~server/db/import-queue";
import { maxPage } from "~server/db/people-lists";
import { pageParam } from "~server/http/page-param";
import { previewImport, runImport } from "~server/library/import";
import {
  parseImportFile,
  type ParseError,
  type Skipped,
} from "~server/library/import-file";
import {
  importsPerDay,
  maxImportBytes,
  maxImportEntries,
  maxWaitingTitles,
} from "~server/library/import-limits";
import { titleFetchesPerDay } from "~server/db/title-budget";
import { rateLimit } from "~server/rate-limit";
import {
  getClerkKeys,
  getDb,
  getMediaProviders,
  getWriteLimiter,
} from "~server/runtime-env";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";

// The file, or the file again when the person confirms, plus a few short fields. The text that
// comes back can be up to twice the file: a browser sends each line break of a field as two bytes,
// so a file that is all short lines grows that much (SAG-368). The text is read with its line
// breaks as they were and weighed again below, so a file the preview took is never refused here
// for its size.
const maxFormBytes = 2 * maxImportBytes + 16 * 1024;

// Each code has its text in app/locales, under settings.import.errors.
type ErrorCode =
  | ParseError
  | "file_missing"
  | "file_too_large"
  | "queue_full"
  | "day_limit"
  | "busy"
  | "generic";

const formSchema = z.strictObject({
  intent: z.enum(["preview", "confirm"]),
  file: z.instanceof(File).optional(),
  payload: z.string().optional(),
  replace: z.literal("on").optional(),
  keepVisibility: z.literal("on").optional(),
});

const fail = (error: ErrorCode, status = 400) =>
  data({ ok: false as const, error }, { status, headers: privateHeaders });

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  // What the latest import did and what still waits for the background queue (SAG-241).
  // The titles that did not come in are listed a page at a time (`?page=`).
  const skippedPage = pageParam(args.request, maxPage);
  const progress = await latestImportProgress(
    await getDb(),
    user.id,
    skippedPage,
  );
  // Adds Clerk's state for this page, so Clerk's script can renew the session (ClerkSession).
  return rootAuthLoader(args, () => ({
    title: t("settings.import.title"),
    publishableKey: keys.publishableKey,
    perDay: titleFetchesPerDay,
    skippedPage,
    progress: progress
      ? { ...progress, createdAt: progress.createdAt.toISOString() }
      : null,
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

export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to write into someone's library.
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
    `import:${user.id}`,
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
    if (form.file.size > maxImportBytes) return fail("file_too_large", 413);
    text = await form.file.text();
  } else {
    if (form.payload === undefined) return fail("file_missing");
    text = withLineFeeds(form.payload);
    if (new TextEncoder().encode(text).length > maxImportBytes) {
      return fail("file_too_large", 413);
    }
  }

  // The file is read again at every step: nothing from the preview is trusted.
  const parsed = parseImportFile(text);
  if (!parsed.ok) return fail(parsed.error);

  const deps = { db: await getDb(), providers: getMediaProviders() };
  if (form.intent === "preview") {
    return data(
      {
        ok: true as const,
        step: "preview" as const,
        preview: await previewImport(deps, user.id, parsed.value),
        payload: text,
      },
      { headers: privateHeaders },
    );
  }
  // The titles we hold are written now; the ones only a provider knows wait in the queue, which
  // the scheduled job saves inside the per-person budget (ADR-047).
  const result = await runImport(deps, user.id, parsed.value, {
    replace: form.replace === "on",
    keepVisibility: form.keepVisibility === "on",
    locale: getLocale(args.context) === "en" ? "en" : "es",
  });
  // The person already has as many titles waiting as one may have (SAG-368).
  if (result === "queue_full") return fail("queue_full", 409);
  // Another import of the person is being written, or their imports of the day are spent.
  if (result === "busy") return fail("busy", 409);
  if (result === "day_limit") return fail("day_limit", 429);
  return data(
    { ok: true as const, step: "done" as const, result },
    { headers: privateHeaders },
  );
}

/** Up to this many titles left out are shown open; more fold up behind their count. */
const skippedOpenUpTo = 10;

function SkippedList({
  skipped,
  total = skipped.length,
  paging,
}: {
  skipped: Skipped[];
  /** All the titles left out, when `skipped` holds only some of them. */
  total?: number;
  /** The latest import lists them all, a page at a time; a result before the queue lists 50. */
  paging?: { page: number; pathTo: (page: number) => string };
}) {
  const { t } = useTranslation();
  // A page past the last one (a stale link) has no titles but still shows the way back.
  if (skipped.length === 0 && !(paging && paging.page > 1)) return null;
  return (
    // A long list would stretch the page, so it folds up when there are many; the count in the
    // heading says how many are in it. A later page was opened on purpose, so it stays open.
    <details
      className="mt-4"
      open={total <= skippedOpenUpTo || (paging?.page ?? 1) > 1}
    >
      <summary className="min-h-10 cursor-pointer py-2 font-semibold">
        <h3 className="inline">
          {t("settings.import.skippedTitle", { count: total })}
        </h3>
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-6">
        {skipped.slice(0, skippedShown).map((item, index) => (
          <li key={index} className="break-words">
            {t("settings.import.skippedLine", {
              title: item.title || t("settings.import.untitled"),
              reason: t(`settings.import.reasons.${item.reason}`),
            })}
          </li>
        ))}
      </ul>
      {paging ? (
        <ProfilePagination
          page={paging.page}
          hasMore={paging.page * skippedShown < total}
          pathTo={paging.pathTo}
          label={t("settings.import.skipped")}
          plain
        />
      ) : total > 50 ? (
        <p className="text-fg-muted mt-2 text-sm">
          {t("settings.import.skippedMore", { count: total - 50 })}
        </p>
      ) : null}
    </details>
  );
}

type Progress = {
  total: number;
  pending: number;
  skippedCount: number;
  skipped: Skipped[];
};

/**
 * What the latest import did: how many titles are in the library, how many still wait for the
 * background queue, and which ones could not be imported and why (SAG-241).
 */
function ImportProgress({
  progress,
  perDay,
  skippedPage,
}: {
  progress: Progress;
  perDay: number;
  skippedPage: number;
}) {
  const { t } = useTranslation();
  const inLibrary = progress.total - progress.pending - progress.skippedCount;
  // Titles dealt with: in the library or listed as a problem. It reaches 100% when the import ends.
  const resolved = progress.total - progress.pending;
  const percent =
    progress.total > 0 ? Math.floor((resolved / progress.total) * 100) : 100;
  return (
    <section className="mt-8" aria-labelledby="import-progress">
      <h2 id="import-progress" className="text-xl font-semibold">
        {t("settings.import.progress.title")}
      </h2>
      <p className="mt-2">
        {t("settings.import.progress.count", {
          done: inLibrary,
          total: progress.total,
        })}
      </p>
      {progress.pending > 0 ? (
        <div className="mt-2">
          <MeterBar value={resolved} max={progress.total} />
          <p className="text-fg-muted mt-1 text-sm">
            {t("settings.import.progress.percent", { percent })}
          </p>
        </div>
      ) : null}
      <p className="text-fg-muted mt-1">
        {progress.pending > 0
          ? t("settings.import.progress.waiting", {
              count: progress.pending,
              max: perDay,
            })
          : t("settings.import.progress.finished")}
      </p>
      {progress.skippedCount > 0 ? (
        <div className="mt-4">
          <p className="border-danger-edge bg-danger-bg text-danger-fg rounded-md border px-4 py-3 font-semibold">
            {t("settings.import.progress.problems", {
              count: progress.skippedCount,
            })}
          </p>
          <SkippedList
            skipped={progress.skipped}
            total={progress.skippedCount}
            paging={{
              page: skippedPage,
              pathTo: (page) => `/settings/import?page=${page}#import-progress`,
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

export default function SettingsImport({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const submit = useSubmit();
  // Reading a backup in the browser takes a moment before the sending starts.
  const [preparing, setPreparing] = useState(false);
  // A person who moved to another page while the file was read is not pulled back by its sending.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const busy = navigation.state === "submitting";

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
            {t("settings.import.back")}
          </BackLink>
        </p>
        <h1 className="mt-4 text-3xl font-bold">
          {t("settings.import.title")}
        </h1>
        <p className="text-fg-muted mt-2">{t("settings.import.description")}</p>

        {actionData?.ok === false ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-6 rounded-md border px-4 py-3 font-semibold"
          >
            {t(`settings.import.errors.${actionData.error}`, {
              max: maxImportEntries,
              mb: maxImportBytes / (1024 * 1024),
              waiting: maxWaitingTitles,
              perDay: importsPerDay,
            })}
          </p>
        ) : null}

        {loaderData.progress ? (
          <ImportProgress
            progress={loaderData.progress}
            perDay={loaderData.perDay}
            skippedPage={loaderData.skippedPage}
          />
        ) : null}

        {actionData?.ok === true && actionData.step === "done" ? (
          <section className="mt-8" role="status">
            <h2 className="text-xl font-semibold">
              {t("settings.import.done.title")}
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-6">
              <li>
                {t("settings.import.done.added", {
                  count: actionData.result.added,
                })}
              </li>
              {actionData.result.replaced > 0 ? (
                <li>
                  {t("settings.import.done.replaced", {
                    count: actionData.result.replaced,
                  })}
                </li>
              ) : null}
              {actionData.result.kept > 0 ? (
                <li>
                  {t("settings.import.done.kept", {
                    count: actionData.result.kept,
                  })}
                </li>
              ) : null}
              {actionData.result.queued > 0 ? (
                <li>
                  {t("settings.import.done.queued", {
                    count: actionData.result.queued,
                  })}
                </li>
              ) : null}
            </ul>
            <p className="mt-4">
              {/* A plain link: the library has its own security policy. */}
              <a href="/library" className={secondaryLinkClass}>
                {t("settings.import.done.library")}
              </a>
            </p>
          </section>
        ) : null}

        {actionData?.ok === true && actionData.step === "preview" ? (
          <section className="mt-8">
            <h2 className="text-xl font-semibold">
              {t("settings.import.preview.title")}
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-6">
              <li>
                {t("settings.import.preview.add", {
                  count: actionData.preview.add,
                })}
              </li>
              <li>
                {t("settings.import.preview.exists", {
                  count: actionData.preview.exists,
                })}
              </li>
              {actionData.preview.fetch > 0 ? (
                <li>
                  {t("settings.import.preview.fetch", {
                    count: actionData.preview.fetch,
                    max: actionData.preview.perDay,
                  })}
                </li>
              ) : null}
              {actionData.preview.match > 0 ? (
                <li>
                  {t("settings.import.preview.match", {
                    count: actionData.preview.match,
                  })}
                </li>
              ) : null}
              {actionData.preview.shared.public > 0 ? (
                <li>
                  {t("settings.import.preview.sharedPublic", {
                    count: actionData.preview.shared.public,
                  })}
                </li>
              ) : null}
              {actionData.preview.shared.friends > 0 ? (
                <li>
                  {t("settings.import.preview.sharedFriends", {
                    count: actionData.preview.shared.friends,
                  })}
                </li>
              ) : null}
            </ul>
            <SkippedList skipped={actionData.preview.skipped} />
            {/* The text of the file goes back as it is: URL-encoded it grew up to one and a half
                times and passed the limit the file itself had passed (SAG-368). */}
            <Form
              method="post"
              encType="multipart/form-data"
              className="mt-6 space-y-4"
            >
              <input type="hidden" name="intent" value="confirm" />
              <input type="hidden" name="payload" value={actionData.payload} />
              <div className="flex items-start gap-3 [overflow-wrap:anywhere]">
                <input
                  id="replace"
                  name="replace"
                  type="checkbox"
                  className="mt-3 h-5 w-5 shrink-0"
                  aria-describedby="replace-hint"
                />
                <div>
                  <label
                    htmlFor="replace"
                    className="inline-block py-2 font-semibold"
                  >
                    {t("settings.import.replace")}
                  </label>
                  <p id="replace-hint" className="text-fg-muted text-sm">
                    {t("settings.import.replaceHint")}
                  </p>
                </div>
              </div>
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
                    {t("settings.import.keepVisibility")}
                  </label>
                  <p id="keepVisibility-hint" className="text-fg-muted text-sm">
                    {t("settings.import.keepVisibilityHint")}
                  </p>
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className={primaryButtonClass}
              >
                {busy
                  ? t("settings.import.importing")
                  : t("settings.import.confirm")}
              </button>
            </Form>
          </section>
        ) : null}

        <Form
          method="post"
          encType="multipart/form-data"
          className="mt-8 space-y-4"
          // Without JavaScript the form sends the whole file, which the server reads the same way.
          onSubmit={(event) => {
            event.preventDefault();
            if (preparing || busy) return;
            setPreparing(true);
            void withSmallerFile(new FormData(event.currentTarget))
              .then((fields) =>
                shown.current
                  ? submit(fields, {
                      method: "post",
                      encType: "multipart/form-data",
                    })
                  : undefined,
              )
              .finally(() => setPreparing(false));
          }}
        >
          <input type="hidden" name="intent" value="preview" />
          <div>
            <label htmlFor="file" className="font-semibold">
              {t("settings.import.file")}
            </label>
            <input
              id="file"
              name="file"
              type="file"
              accept="application/json,.json,text/csv,.csv"
              required
              aria-describedby="file-hint"
              className={inputClass}
            />
            <p id="file-hint" className="text-fg-muted mt-1 text-sm">
              {t("settings.import.fileHint", {
                max: maxImportEntries,
                mb: maxImportBytes / (1024 * 1024),
              })}
            </p>
            <p className="text-sm">
              {/* A static file: the columns the CSV import reads, with an example of each type. */}
              <a href="/import-template.csv" download className={linkClass}>
                {t("settings.import.template")}
              </a>
            </p>
          </div>
          <button
            type="submit"
            disabled={busy || preparing}
            className={primaryButtonClass}
          >
            {busy || preparing
              ? t("settings.import.previewing")
              : t("settings.import.previewButton")}
          </button>
        </Form>
      </main>
    </ClerkSession>
  );
}
