import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  errorReportSchema,
  reportBrowserError,
  reportJobError,
  reportServerError,
} from "./report";

const mocks = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureEvent: vi.fn(),
}));
vi.mock("@sentry/cloudflare", () => ({
  captureException: mocks.captureException,
  captureEvent: mocks.captureEvent,
}));

beforeEach(() => {
  mocks.captureException.mockClear();
  mocks.captureEvent.mockClear();
});

function request(headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new Request("https://sagashelf.app/u/ana?tab=lists", {
    headers,
    signal,
  });
}

describe("reportServerError", () => {
  it("sends the error with the page, the status and the Postgres code as tags", () => {
    const error = Object.assign(new Error("params: ana"), { code: "23505" });
    reportServerError(error, request(), "/u/:username");

    expect(mocks.captureException).toHaveBeenCalledWith(error, {
      tags: { source: "server", path: "/u/:username", pg_code: "23505" },
    });
  });

  it("sends a failure answered with a 500, by the error that caused it", () => {
    const cause = new TypeError("boom");
    const response = {
      status: 500,
      statusText: "",
      internal: true,
      data: null,
      error: cause,
    };
    reportServerError(response, request(), null);
    expect(mocks.captureException).toHaveBeenCalledWith(cause, {
      tags: { source: "server", status: "500" },
    });
  });

  it("sends nothing for an answer under 500", () => {
    const notFound = {
      status: 404,
      statusText: "Not Found",
      internal: true,
      data: "",
      error: new Error("No route matches URL"),
    };
    reportServerError(notFound, request(), null);
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("sends nothing for a visitor who asked not to be tracked, or who left", () => {
    reportServerError(new Error("x"), request({ "Sec-GPC": "1" }), "/");
    reportServerError(new Error("x"), request({ DNT: "1" }), "/");
    const controller = new AbortController();
    controller.abort();
    reportServerError(new Error("x"), request({}, controller.signal), "/");
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("sends a value that is not an error as an event of its kind, without the value or frames of ours", () => {
    reportServerError("ana@example.test", request(), "/");
    expect(mocks.captureException).not.toHaveBeenCalled();
    expect(mocks.captureEvent).toHaveBeenCalledWith({
      level: "error",
      exception: { values: [{ type: "NotAnError" }] },
      tags: { source: "server", path: "/" },
    });
  });

  it("sends a 500 with no error behind it as an event of its kind", () => {
    const response = {
      status: 503,
      statusText: "",
      internal: false,
      data: "x",
    };
    reportServerError(response, request(), null);
    expect(mocks.captureEvent).toHaveBeenCalledWith({
      level: "error",
      exception: { values: [{ type: "ErrorResponse" }] },
      tags: { source: "server", status: "503" },
    });
  });
});

describe("reportJobError", () => {
  it("sends the error with the name of the job", () => {
    const error = new Error("timeout");
    reportJobError("announce-volumes", error);
    expect(mocks.captureException).toHaveBeenCalledWith(error, {
      tags: { source: "job", job: "announce-volumes" },
    });
  });

  it("sends a value that is not an error as an event of its kind", () => {
    reportJobError("announce-volumes", "timeout");
    expect(mocks.captureEvent).toHaveBeenCalledWith({
      level: "error",
      exception: { values: [{ type: "NotAnError" }] },
      tags: { source: "job", job: "announce-volumes" },
    });
  });
});

const report = {
  kind: "window" as const,
  name: "TypeError",
  path: "/u/:username",
  frames: [
    { file: "/assets/root-abc.js", fn: "onClick", line: 1, col: 200 },
    { file: "/assets/chunk-x.js", line: 3, col: 4 },
  ],
};

describe("reportBrowserError", () => {
  it("sends the frames oldest first, as Sentry reads them", () => {
    reportBrowserError(report);
    expect(mocks.captureEvent).toHaveBeenCalledWith({
      level: "error",
      platform: "javascript",
      exception: {
        values: [
          {
            type: "TypeError",
            mechanism: { type: "window", handled: false },
            stacktrace: {
              frames: [
                {
                  filename: "/assets/chunk-x.js",
                  function: undefined,
                  lineno: 3,
                  colno: 4,
                  in_app: true,
                },
                {
                  filename: "/assets/root-abc.js",
                  function: "onClick",
                  lineno: 1,
                  colno: 200,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
      tags: { source: "browser", path: "/u/:username", kind: "window" },
    });
  });
});

describe("errorReportSchema", () => {
  it("takes a report of our own scripts", () => {
    expect(errorReportSchema.safeParse(report).success).toBe(true);
  });

  it.each([
    ["a message", { ...report, message: "ana typed this" }],
    ["a name with text", { ...report, name: "Error: ana typed this" }],
    ["a path with spaces", { ...report, path: "/u/ana typed" }],
    ["a path with a query", { ...report, path: "/search?q=ana" }],
    ["no frames", { ...report, frames: [] }],
    [
      "a frame of another site",
      {
        ...report,
        frames: [{ file: "https://evil.test/x.js", line: 1, col: 1 }],
      },
    ],
    [
      "a frame of an extension",
      {
        ...report,
        frames: [{ file: "chrome-extension://abc/x.js", line: 1, col: 1 }],
      },
    ],
    [
      "a frame outside the build",
      { ...report, frames: [{ file: "/app/root.tsx", line: 1, col: 1 }] },
    ],
    [
      "too many frames",
      { ...report, frames: Array.from({ length: 21 }, () => report.frames[1]) },
    ],
    ["another kind", { ...report, kind: "console" }],
  ])("refuses %s", (_, body) => {
    expect(errorReportSchema.safeParse(body).success).toBe(false);
  });
});
