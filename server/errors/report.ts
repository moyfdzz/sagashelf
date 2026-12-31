import { captureEvent, captureException } from "@sentry/cloudflare";
import { z } from "zod";

import { optedOut } from "../analytics/event";
import { isTrackedPage } from "../analytics/pages";
import { describeError } from "../http/error-log";
import { safeFunction, safeName } from "./sentry";

/**
 * The errors that reach Sentry (SAG-260, ADR-087): one nobody handled on the server, one a page
 * reported from the browser, and a scheduled job that failed. Each is sent with tags we set, and
 * `scrubEvent` (`server/errors/sentry.ts`) keeps only the allowed fields. With Sentry off (no
 * `SENTRY_DSN`) every capture does nothing.
 */

/**
 * An error nobody handled on the server. `page` is the page the path is, as the tracker names it
 * (`/u/:username`, see `pageOf` in `app/lib/tracker.ts`), so no name or slug leaves the Worker. An
 * answer under 500 (a page that does not exist, a refused method) is not a failure of the site, and
 * a visitor who asked not to be tracked (Global Privacy Control or Do Not Track) is not reported.
 */
export function reportServerError(
  error: unknown,
  request: Request,
  page: string | null,
): void {
  if (request.signal.aborted || optedOut(request.headers)) return;
  const line = describeError(error, request);
  if (line.status !== undefined && line.status < 500) return;

  const tags: Record<string, string> = { source: "server" };
  if (page) tags.path = page;
  if (line.status !== undefined) tags.status = String(line.status);
  if (line.code) tags.pg_code = line.code;

  // A response thrown by a loader keeps the error that caused it in `error` (see `describeError`).
  const cause =
    error instanceof Error ? error : (error as { error?: unknown })?.error;
  capture(cause, line.error, tags);
}

/**
 * An error with its frames, or, for a value that is not an error, an event of its kind with no
 * frames: an error made here would carry the frames of this file, and Sentry would group every
 * such failure as one.
 */
function capture(error: unknown, kind: string, tags: Record<string, string>) {
  if (error instanceof Error) {
    captureException(error, { tags });
    return;
  }
  captureEvent({
    level: "error",
    exception: { values: [{ type: kind }] },
    tags,
  });
}

/** A scheduled job that failed, by its name (`job.failed` in the log). */
export function reportJobError(job: string, error: unknown): void {
  capture(error, "NotAnError", { source: "job", job });
}

/** The biggest report a page may send. */
export const maxErrorReportBytes = 4096;

/**
 * What a page sends about an error (`app/lib/error-report.ts`): the name, the frames of our own
 * scripts and the page the path is. Never the message. A file is a script of the build, under
 * `/assets/`, so nothing of another site or an extension comes in. The path is a page as the
 * tracker names it (`isTrackedPage`, SAG-358), so a name or a made-up text cannot ride in its tag.
 */
export const errorReportSchema = z.strictObject({
  kind: z.enum(["router", "window", "rejection"]),
  name: z.string().regex(safeName),
  path: z
    .string()
    .max(200)
    .regex(/^\/[A-Za-z0-9_\-:./]*$/)
    .refine(isTrackedPage),
  frames: z
    .array(
      z.strictObject({
        file: z.string().regex(/^\/assets\/[A-Za-z0-9_.-]{1,120}\.js$/),
        fn: z.string().regex(safeFunction).optional(),
        line: z.number().int().min(1).max(10_000_000),
        col: z.number().int().min(0).max(10_000_000),
      }),
    )
    .min(1)
    .max(20),
});

export type ErrorReport = z.infer<typeof errorReportSchema>;

/**
 * The most reports of pages one isolate sends on in an hour (SAG-358). A script can send the
 * `Origin` itself and change its address, so past the rate limit of the route this bounds what a
 * flood costs in Sentry: an isolate lives for minutes or hours and there are few of them. Without
 * a flood a real error is still seen, since Sentry groups the repeats and twenty an hour show every
 * new one. The price: a script that fills the hour hides the errors of pages that this isolate gets
 * until the hour ends. That is the better loss, since the quota it would spend otherwise is the one
 * the errors of the server and of the jobs need for the whole month, and those are never counted
 * here. The first report dropped in an hour writes `errors.capped` in the log, so a flood is seen.
 */
export const maxBrowserReportsPerHour = 20;
const hourMs = 3_600_000;
let hourStart = 0;
let sentThisHour = 0;

/** Whether this isolate may send one more report of a page now, counting it if so. */
function takeBrowserReport(now: number): boolean {
  // A clock that went back starts a new hour too, so a wrong time cannot close the count for good.
  if (now - hourStart >= hourMs || now < hourStart) {
    hourStart = now;
    sentThisHour = 0;
  }
  sentThisHour += 1;
  if (sentThisHour <= maxBrowserReportsPerHour) return true;
  if (sentThisHour === maxBrowserReportsPerHour + 1) {
    console.log(JSON.stringify({ event: "errors.capped" }));
  }
  return false;
}

/**
 * Sends what a page reported, unless this isolate already sent its share of the hour. Frames come
 * newest first from the browser; Sentry wants them last.
 */
export function reportBrowserError(report: ErrorReport): void {
  if (!takeBrowserReport(Date.now())) return;
  captureEvent({
    level: "error",
    platform: "javascript",
    exception: {
      values: [
        {
          type: report.name,
          mechanism: { type: report.kind, handled: false },
          stacktrace: {
            frames: report.frames
              .map((frame) => ({
                filename: frame.file,
                function: frame.fn,
                lineno: frame.line,
                colno: frame.col,
                in_app: true,
              }))
              .reverse(),
          },
        },
      ],
    },
    tags: { source: "browser", path: report.path, kind: report.kind },
  });
}
