import type {
  CloudflareOptions,
  ErrorEvent,
  Exception,
  StackFrame,
} from "@sentry/cloudflare";

/**
 * What Sentry may receive, written once (SAG-260, ADR-087). The rule is the one of the Worker log
 * (SAG-134, `server/http/error-log.ts`): what failed and where, never what it was holding. The message
 * of an error is never sent, since a failed statement carries its values in it (private notes,
 * usernames, the address of a Discord webhook). So an event is built again from a short list of
 * fields: the name of the error, its stack frames, how it was caught, and a few tags we set. The
 * request, its headers and cookies, the person, the breadcrumbs and anything an integration added are
 * left behind, whatever the SDK put there.
 */

/** A Sentry DSN: `https://<key>@<host>/<project>`. Anything else leaves Sentry off. */
const dsnPattern = /^https:\/\/[0-9a-f]{16,64}@[a-z0-9.-]+\/\d{1,20}$/;
/** An error name is a class name. Anything else is not trusted to be one. */
export const safeName = /^[A-Za-z][A-Za-z0-9_.$-]{0,59}$/;
/** A function name of a frame; a copy lives in `app/lib/error-report.ts` (a test compares them). */
export const safeFunction = /^[A-Za-z0-9_$.<>[\] /-]{1,120}$/;
const maxFrames = 50;

/** Where an error came from: every event we send says it (`server/errors/report.ts`). */
const sources = new Set(["server", "job", "browser"]);

/** The tags we set; any other one is dropped. */
const keptTags = ["source", "path", "status", "pg_code", "job", "kind"];
const tagValue = /^[A-Za-z0-9_:/*.-]{1,200}$/;

/**
 * The integrations that keep only what the event is already made of: the rest add the request, the
 * console or the calls made with `fetch`, which `scrubEvent` would drop anyway.
 */
const keptIntegrations = new Set([
  "Dedupe",
  "EventFilters",
  "FunctionToString",
  "LinkedErrors",
]);

/** The DSN when it looks like one; with none, Sentry stays off (CI, previews, local development). */
export function sentryDsn(value: unknown): string | undefined {
  return typeof value === "string" && dsnPattern.test(value)
    ? value
    : undefined;
}

/**
 * The name of a script, without its folders or its query: `server-build-a1b2.js`. The folders of a
 * local build hold the name of the computer's user, and nothing else of them helps.
 */
const scriptName = /^[A-Za-z0-9_.-]{1,120}\.m?js$/;

/**
 * A frame, or `null` for one that is not a line of a script. The SDK reads the frames from the text of
 * the stack, which starts with the message, and a message of several lines (the SQL of a failed
 * statement) can give a "frame" made of its words: in a local run one came as `IS NULL`.
 */
function scrubFrame(frame: StackFrame): StackFrame | null {
  const name = frame.filename?.split(/[?#]/)[0]?.split(/[/\\]/).pop();
  if (!name || !scriptName.test(name)) return null;
  const kept: StackFrame = { filename: name };
  if (frame.function && safeFunction.test(frame.function)) {
    kept.function = frame.function;
  }
  if (typeof frame.lineno === "number") kept.lineno = frame.lineno;
  if (typeof frame.colno === "number") kept.colno = frame.colno;
  if (typeof frame.in_app === "boolean") kept.in_app = frame.in_app;
  return kept;
}

function scrubException(exception: Exception): Exception {
  const kept: Exception = {
    type:
      exception.type && safeName.test(exception.type)
        ? exception.type
        : "Error",
  };
  if (exception.mechanism) {
    kept.mechanism = {
      type: exception.mechanism.type,
      handled: exception.mechanism.handled,
    };
  }
  const frames = (exception.stacktrace?.frames ?? [])
    .map(scrubFrame)
    .filter((frame) => frame !== null)
    .slice(-maxFrames);
  if (frames.length > 0) kept.stacktrace = { frames };
  return kept;
}

/**
 * The event Sentry receives, rebuilt from the allowed fields; `null` drops it. Only errors are
 * captured, so an event with no exception (a message) is dropped.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent | null {
  const exceptions = event.exception?.values;
  if (!exceptions || exceptions.length === 0) return null;
  // The SDK also captures by itself what the handlers throw. Those skip the rules of
  // `server/errors/report.ts` (Global Privacy Control, the page, under 500), so only an event we
  // sent, which says where it came from, goes.
  const source = event.tags?.source;
  if (typeof source !== "string" || !sources.has(source)) return null;

  const tags: Record<string, string> = {};
  for (const name of keptTags) {
    const value = event.tags?.[name];
    const text = typeof value === "number" ? String(value) : value;
    if (typeof text === "string" && tagValue.test(text)) tags[name] = text;
  }

  const kept: ErrorEvent = {
    type: undefined,
    exception: { values: exceptions.map(scrubException) },
    tags,
  };
  if (event.event_id) kept.event_id = event.event_id;
  if (event.timestamp) kept.timestamp = event.timestamp;
  if (event.platform) kept.platform = event.platform;
  if (event.level) kept.level = event.level;
  if (event.environment) kept.environment = event.environment;
  if (event.sdk)
    kept.sdk = { name: event.sdk.name, version: event.sdk.version };
  return kept;
}

/**
 * The options of the SDK for one invocation. Without a valid `SENTRY_DSN` it is off and sends
 * nothing. No tracing (no `tracesSampleRate`), no breadcrumbs, no personal data, and every event
 * goes through `scrubEvent`.
 */
export function sentryOptions(env: {
  SENTRY_DSN?: unknown;
  APP_ENV?: unknown;
}): CloudflareOptions {
  const dsn = sentryDsn(env.SENTRY_DSN);
  return {
    dsn,
    enabled: dsn !== undefined,
    environment: typeof env.APP_ENV === "string" ? env.APP_ENV : undefined,
    // Collect nothing about the request or the person in the first place; `scrubEvent` is the
    // second guard.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    integrations: (defaults) =>
      defaults.filter((integration) => keptIntegrations.has(integration.name)),
    beforeSend: scrubEvent,
  };
}
