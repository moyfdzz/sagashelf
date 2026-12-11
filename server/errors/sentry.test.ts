import type { ErrorEvent } from "@sentry/cloudflare";
import { describe, expect, it } from "vitest";

import { scrubEvent, sentryDsn, sentryOptions } from "./sentry";

const dsn =
  "https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/42";

/** An event as the SDK could build it, with everything that must never leave the Worker. */
function fullEvent(): ErrorEvent {
  return {
    type: undefined,
    event_id: "abc123",
    timestamp: 1_765_000_000,
    platform: "javascript",
    level: "error",
    environment: "production",
    release: "1.0.0",
    server_name: "worker-host",
    message: "insert failed params: secret note",
    logentry: { message: "secret note" },
    exception: {
      values: [
        {
          type: "DrizzleQueryError",
          value:
            'Failed query: insert ... params: ana@example.test,"my private note"',
          mechanism: { type: "auto.http", handled: false, data: { x: "1" } },
          stacktrace: {
            frames: [
              {
                filename: "/assets/root-abc.js?token=secret",
                abs_path:
                  "https://sagashelf.app/assets/root-abc.js?token=secret",
                function: "loader",
                lineno: 10,
                colno: 5,
                in_app: true,
                vars: { email: "ana@example.test" },
                context_line: "const note = 'my private note'",
                pre_context: ["x"],
                post_context: ["y"],
              },
            ],
          },
        },
      ],
    },
    request: {
      url: "https://sagashelf.app/u/ana?q=private",
      headers: {
        Cookie: "__session=secret",
        "CF-Connecting-IP": "203.0.113.7",
      },
      cookies: { __session: "secret" },
      query_string: "q=private",
      data: "body",
    },
    user: {
      id: "user-1",
      email: "ana@example.test",
      ip_address: "203.0.113.7",
    },
    breadcrumbs: [{ message: "console.log secret" }],
    extra: { note: "my private note" },
    contexts: { cloud_resource: { "cloud.provider": "cloudflare" } },
    tags: {
      source: "server",
      path: "/u/:username",
      status: "500",
      pg_code: "23505",
      username: "ana",
      url: "https://sagashelf.app/u/ana",
    },
    modules: { zod: "4" },
    sdk: {
      name: "sentry.javascript.cloudflare",
      version: "11.26.0",
      integrations: ["x"],
      packages: [],
    },
  };
}

describe("sentryDsn", () => {
  it("takes a DSN and refuses anything else", () => {
    expect(sentryDsn(dsn)).toBe(dsn);
    expect(sentryDsn(undefined)).toBeUndefined();
    expect(sentryDsn("")).toBeUndefined();
    expect(sentryDsn("http://abc@o1.ingest.sentry.io/1")).toBeUndefined();
    expect(sentryDsn("https://sagashelf.app/")).toBeUndefined();
    expect(sentryDsn(42)).toBeUndefined();
  });
});

describe("scrubEvent", () => {
  it("keeps only the name, the frames, how it was caught and our tags", () => {
    expect(scrubEvent(fullEvent())).toEqual({
      type: undefined,
      event_id: "abc123",
      timestamp: 1_765_000_000,
      platform: "javascript",
      level: "error",
      environment: "production",
      sdk: { name: "sentry.javascript.cloudflare", version: "11.26.0" },
      exception: {
        values: [
          {
            type: "DrizzleQueryError",
            mechanism: { type: "auto.http", handled: false },
            stacktrace: {
              frames: [
                {
                  filename: "root-abc.js",
                  function: "loader",
                  lineno: 10,
                  colno: 5,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
      tags: {
        source: "server",
        path: "/u/:username",
        status: "500",
        pg_code: "23505",
      },
    });
  });

  it("never lets a value of the event through", () => {
    const sent = JSON.stringify(scrubEvent(fullEvent()));
    for (const secret of [
      "ana@example.test",
      "private",
      "secret",
      "203.0.113.7",
      "user-1",
      "worker-host",
      "Failed query",
      "/u/ana",
      "token",
    ]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("drops an event we did not send: the SDK's own capture, with no source or another one", () => {
    const none = fullEvent();
    none.tags = {};
    expect(scrubEvent(none)).toBeNull();
    const other = fullEvent();
    other.tags = { source: "console" };
    expect(scrubEvent(other)).toBeNull();
    for (const source of ["server", "job", "browser"]) {
      const event = fullEvent();
      event.tags = { source };
      expect(scrubEvent(event)?.tags).toEqual({ source });
    }
  });

  it("drops an event that is not an error", () => {
    const event = fullEvent();
    delete event.exception;
    expect(scrubEvent(event)).toBeNull();
    expect(
      scrubEvent({ ...fullEvent(), exception: { values: [] } }),
    ).toBeNull();
  });

  it("names an error with a name that is not a class name 'Error'", () => {
    const event = fullEvent();
    const values = event.exception?.values ?? [];
    values[0] = { ...values[0], type: "ana@example.test wrote this" };
    expect(scrubEvent(event)?.exception?.values?.[0]?.type).toBe("Error");
  });

  it("drops a tag value that could carry text, and a function name that is not one", () => {
    const event = fullEvent();
    event.tags = { source: "server", path: "/u/ana note with spaces" };
    const frame = event.exception?.values?.[0]?.stacktrace?.frames?.[0];
    if (frame) frame.function = "eval at <anonymous> ('secret')";
    const scrubbed = scrubEvent(event);
    expect(scrubbed?.tags).toEqual({ source: "server" });
    expect(
      scrubbed?.exception?.values?.[0]?.stacktrace?.frames?.[0]?.function,
    ).toBeUndefined();
  });

  it("keeps only lines of a script, by its name, never words of the message read as a frame", () => {
    const event = fullEvent();
    const exception = event.exception?.values?.[0];
    if (exception) {
      // What a local run of a failed statement really gave (SAG-260).
      exception.stacktrace = {
        frames: [
          { filename: "index 1", function: "Promise.all", in_app: true },
          {
            filename:
              "C:/Users/someone/sagashelf/build/server/assets/server-build-BPD0y8Wc.js",
            function: "findProfile",
            lineno: 65206,
            colno: 16,
          },
          { filename: "IS NULL", in_app: true },
          { filename: "ana@example.test", function: "x" },
          { function: "noFile" },
          { filename: "C:\\build\\server\\index.js", lineno: 3 },
        ],
      };
    }
    expect(
      scrubEvent(event)?.exception?.values?.[0]?.stacktrace?.frames,
    ).toEqual([
      {
        filename: "server-build-BPD0y8Wc.js",
        function: "findProfile",
        lineno: 65206,
        colno: 16,
      },
      { filename: "index.js", lineno: 3 },
    ]);
  });

  it("leaves out the stack when no frame is a line of a script", () => {
    const event = fullEvent();
    const exception = event.exception?.values?.[0];
    if (exception) exception.stacktrace = { frames: [{ filename: "IS NULL" }] };
    expect(
      scrubEvent(event)?.exception?.values?.[0]?.stacktrace,
    ).toBeUndefined();
  });

  it("keeps at most the last 50 frames", () => {
    const event = fullEvent();
    const exception = event.exception?.values?.[0];
    if (exception) {
      exception.stacktrace = {
        frames: Array.from({ length: 80 }, (_, i) => ({
          filename: "index.js",
          lineno: i + 1,
        })),
      };
    }
    const frames =
      scrubEvent(event)?.exception?.values?.[0]?.stacktrace?.frames;
    expect(frames).toHaveLength(50);
    expect(frames?.[49]?.lineno).toBe(80);
  });
});

describe("sentryOptions", () => {
  it("is off without a DSN, and with a malformed one", () => {
    expect(sentryOptions({ APP_ENV: "preview" })).toMatchObject({
      dsn: undefined,
      enabled: false,
    });
    expect(sentryOptions({ SENTRY_DSN: "not a dsn" }).enabled).toBe(false);
  });

  it("sends errors only, through the scrub, with no breadcrumbs and no personal data", () => {
    const options = sentryOptions({ SENTRY_DSN: dsn, APP_ENV: "staging" });
    expect(options).toMatchObject({
      dsn,
      enabled: true,
      environment: "staging",
      maxBreadcrumbs: 0,
      beforeSend: scrubEvent,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
    });
    expect(options.tracesSampleRate).toBeUndefined();
    expect(options.beforeBreadcrumb?.({ message: "x" }, undefined)).toBeNull();
  });

  it("keeps only the integrations that add nothing about the request", () => {
    const options = sentryOptions({ SENTRY_DSN: dsn });
    const names = [
      "Dedupe",
      "EventFilters",
      "FunctionToString",
      "LinkedErrors",
      "Fetch",
      "HttpServer",
      "RequestData",
      "Console",
      "ConversationId",
    ];
    const integrations = options.integrations;
    const kept =
      typeof integrations === "function"
        ? integrations(names.map((name) => ({ name })))
        : [];
    expect(kept.map((integration) => integration.name)).toEqual([
      "Dedupe",
      "EventFilters",
      "FunctionToString",
      "LinkedErrors",
    ]);
  });
});
