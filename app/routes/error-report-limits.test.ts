import { describe, expect, it } from "vitest";

import * as page from "~/lib/error-report";
import { errorReportSchema } from "~server/errors/report";
import * as worker from "~server/errors/sentry";

const { errorReportUrl, maxReportsPerPage, reportOf } = page;

/**
 * The page builds a report (`app/lib/error-report.ts`) that the Worker checks
 * (`server/errors/report.ts`), and the two cannot import each other: this keeps them in step, so a
 * report the page sends is never refused for a limit only one side changed (SAG-260).
 */
const origin = "https://sagashelf.app";

describe("the reports of errors of the page and of the Worker", () => {
  it("a report the page builds, at its largest, passes the Worker's check", () => {
    const longName = `n${"a".repeat(59)}`;
    const fn = "f".repeat(120);
    const file = `/assets/${"c".repeat(117)}.js`;
    const error = new Error("x");
    error.name = longName;
    error.stack = Array.from(
      { length: 30 },
      (_, i) => `    at ${fn} (${origin}${file}:${10_000_000 - i}:${i})`,
    ).join("\n");
    // The longest page the tracker names is far under the 200 characters a path may have.
    const report = reportOf(
      error,
      "rejection",
      "/u/:username/library/in_progress",
      origin,
    );

    expect(report?.frames).toHaveLength(20);
    expect(errorReportSchema.safeParse(report).success).toBe(true);
  });

  it("the page and the Worker take the same names of errors and of functions", () => {
    expect(page.safeName.source).toBe(worker.safeName.source);
    expect(page.safeFunction.source).toBe(worker.safeFunction.source);
  });

  it("a page sends its reports to the Worker's route, a few each load", () => {
    expect(errorReportUrl).toBe("/api/errors");
    expect(maxReportsPerPage).toBeLessThanOrEqual(10);
  });
});
