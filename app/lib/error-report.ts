/**
 * What a page says about an error of its own scripts, without the browser (SAG-260, ADR-087). The
 * Worker sends it on to Sentry (`/api/errors`), so the page talks only to its own site: the Content
 * Security Policy needs no new origin and an ad blocker does not stop it. A report carries the name of
 * the error, the frames of our own scripts and the page the path is (`/u/:username`, never the
 * name). Never the message: it can hold what somebody typed.
 */

/** Where a report goes. Same site, so the Content Security Policy needs no new origin. */
export const errorReportUrl = "/api/errors";

/** The most reports one page load sends, so an error in a loop cannot use up the plan of Sentry. */
export const maxReportsPerPage = 5;
const maxFrames = 20;

export type ErrorReportKind = "router" | "window" | "rejection";

export type ReportFrame = {
  file: string;
  fn?: string;
  line: number;
  col: number;
};

export type ErrorReport = {
  kind: ErrorReportKind;
  name: string;
  path: string;
  frames: ReportFrame[];
};

/** Copies of the patterns of `server/errors/sentry.ts`; `app/routes/error-report-limits.test.ts` compares them. */
export const safeName = /^[A-Za-z][A-Za-z0-9_.$-]{0,59}$/;
export const safeFunction = /^[A-Za-z0-9_$.<>[\] /-]{1,120}$/;
/**
 * What the router shows in the browser in place of an error of a loader or an action on the server,
 * which `handleError` already sent with its real frames.
 */
const serverErrorText = "Unexpected Server Error";
const assetFile = /^\/assets\/[A-Za-z0-9_.-]{1,120}\.js$/;
/** Chrome and Safari 15+: `    at name (url:line:col)` or `    at url:line:col`. */
const chromeLine = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;
/** Firefox and older Safari: `name@url:line:col`. */
const firefoxLine = /^(.*?)@(.+?):(\d+):(\d+)$/;

/**
 * The frames of a stack that are scripts of this site's build, newest first. A frame of another site,
 * of an extension or of the page itself is left out, and so is the query of an address.
 */
export function framesOf(
  stack: string | undefined,
  origin: string,
): ReportFrame[] {
  if (!stack) return [];
  const frames: ReportFrame[] = [];
  for (const text of stack.split("\n")) {
    const match = chromeLine.exec(text) ?? firefoxLine.exec(text.trim());
    if (!match) continue;
    const [, fn, url = "", line, col] = match;
    if (!url.startsWith(`${origin}/`)) continue;
    const file = url.slice(origin.length).split(/[?#]/)[0] ?? "";
    if (!assetFile.test(file)) continue;
    const frame: ReportFrame = { file, line: Number(line), col: Number(col) };
    const name = fn?.trim();
    if (name && safeFunction.test(name)) frame.fn = name;
    if (frame.line < 1) continue;
    frames.push(frame);
    if (frames.length === maxFrames) break;
  }
  return frames;
}

/**
 * The report of one error, or `null` when there is nothing of ours to report: a value that is not
 * an error, or an error with no frame of our scripts (an extension, another site's script).
 */
export function reportOf(
  error: unknown,
  kind: ErrorReportKind,
  path: string,
  origin: string,
): ErrorReport | null {
  if (!(error instanceof Error) || error.message === serverErrorText)
    return null;
  const frames = framesOf(error.stack, origin);
  if (frames.length === 0) return null;
  return {
    kind,
    name: safeName.test(error.name) ? error.name : "Error",
    path,
    frames,
  };
}

/** The same error in the same place is sent once per page load. */
export function reportKey(report: ErrorReport): string {
  const top = report.frames[0];
  return `${report.name}@${top?.file}:${top?.line}:${top?.col}`;
}

/*
 * The part that runs in the browser. This module is loaded after the page has hydrated, from a chunk
 * of its own (`ErrorReporting.tsx`), so it adds nothing to the first load of a page. Its state lives
 * here, for the whole document: React mounts a component again on a navigation.
 */
let enabled = false;
let started = false;
let page = "/";
const sent = new Set<string>();

function send(error: unknown, kind: ErrorReportKind, path = page) {
  if (!enabled || sent.size >= maxReportsPerPage) return;
  try {
    const report = reportOf(error, kind, path, window.location.origin);
    if (!report) return;
    const key = reportKey(report);
    if (sent.has(key)) return;
    sent.add(key);
    // `text/plain` is a simple request: it needs no preflight and no new rule of the policy.
    const body = new Blob([JSON.stringify(report)], { type: "text/plain" });
    if (navigator.sendBeacon?.(errorReportUrl, body)) return;
    void fetch(errorReportUrl, {
      method: "POST",
      body,
      keepalive: true,
      credentials: "omit",
    }).catch(() => undefined);
  } catch {
    // A report that cannot be made is lost. Reporting never breaks a page.
  }
}

/**
 * Starts the reports once, and keeps the page the visitor is on. A visitor who asked not to be
 * tracked (Do Not Track, Global Privacy Control) sends nothing.
 */
export function startReports(currentPage: string, optedOut: boolean) {
  page = currentPage;
  if (started) return;
  started = true;
  if (optedOut) return;
  enabled = true;
  window.addEventListener("error", (event) => send(event.error, "window"));
  window.addEventListener("unhandledrejection", (event) =>
    send(event.reason, "rejection"),
  );
}

/** An error of a loader, an action or a render on the browser, which an error boundary showed. */
export function reportRouterError(error: unknown, path: string | null) {
  send(error, "router", path ?? page);
}
