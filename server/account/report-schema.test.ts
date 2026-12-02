import { describe, expect, it } from "vitest";

import { reportFormSchema, reviewReportFormSchema } from "./report-schema";
import {
  canCancelReport,
  isProfileReportKind,
  reasonsOf,
  reviewModerationNotice,
  reportNotice,
  warningNotice,
  warningType,
} from "./report-values";

const report = (fields: Record<string, string>) =>
  reportFormSchema.safeParse({ intent: "report", ...fields });

describe("the reasons of a report", () => {
  // Written by hand: these are what the owner agreed.
  it("are the agreed ones for a picture and for a person", () => {
    expect(reasonsOf("picture")).toEqual([
      "sexual_content",
      "sexual_minors",
      "other_person",
      "violent",
      "other",
    ]);
    expect(reasonsOf("user")).toEqual([
      "spam",
      "harassment",
      "impersonation",
      "hate",
      "other",
    ]);
  });

  it("are refused on the wrong kind, and when unknown", () => {
    expect(report({ kind: "user", reason: "sexual_minors" }).success).toBe(
      false,
    );
    expect(report({ kind: "picture", reason: "spam" }).success).toBe(false);
    expect(report({ kind: "user", reason: "inappropriate" }).success).toBe(
      false,
    );
  });
});

describe("the form of a report", () => {
  it("needs no text, except for the reason other", () => {
    expect(report({ kind: "user", reason: "spam" }).success).toBe(true);

    const empty = report({ kind: "user", reason: "other", details: "   " });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues[0]?.message).toBe("details_required");

    expect(
      report({ kind: "user", reason: "other", details: "why" }).success,
    ).toBe(true);
  });

  it("refuses text over the limit and a field it does not have", () => {
    expect(
      report({ kind: "user", reason: "spam", details: "x".repeat(1001) })
        .success,
    ).toBe(false);
    expect(
      report({ kind: "user", reason: "spam", reporterId: "someone" }).success,
    ).toBe(false);
    expect(
      report({ kind: "picture", reason: "spam", pictureUrl: "x" }).success,
    ).toBe(false);
  });

  // A browser counts a new line as one and sends two; the table counts characters (SAG-175).
  it.each([
    ["a profile", reportFormSchema, "user"],
    ["a review", reviewReportFormSchema, "review"],
  ])(
    "counts a new line and an emoji as one character in the report of %s",
    (_, schema, kind) => {
      const parse = (details: string) =>
        schema.safeParse({
          intent: "report",
          kind,
          reason: "spam",
          details,
        });
      // 499 lines of one letter and two letters more: 1000 characters as the page counts them.
      const longest = `${"a\r\n".repeat(499)}ab`;

      expect(parse(longest).data).toMatchObject({
        details: `${"a\n".repeat(499)}ab`,
      });
      expect(parse(`${longest}c`).success).toBe(false);
      expect(parse("🎬".repeat(1000)).success).toBe(true);
      expect(parse("🎬".repeat(1001)).success).toBe(false);
    },
  );

  it("asks a real id to cancel", () => {
    expect(
      reportFormSchema.safeParse({ intent: "cancel", id: "not-an-id" }).success,
    ).toBe(false);
    expect(
      reportFormSchema.safeParse({
        intent: "cancel",
        id: "018f0000-0000-7000-8000-000000000000",
      }).success,
    ).toBe(true);
  });
});

describe("canCancelReport", () => {
  it("lets an open report go, but never one of minors or one that was answered", () => {
    expect(canCancelReport({ reason: "spam", status: "open" })).toBe(true);
    expect(canCancelReport({ reason: "sexual_minors", status: "open" })).toBe(
      false,
    );
    for (const status of ["reviewing", "resolved", "dismissed"]) {
      expect(canCancelReport({ reason: "spam", status })).toBe(false);
    }
  });
});

describe("reportNotice", () => {
  it("reads a good payload", () => {
    expect(
      reportNotice({ kind: "picture", reason: "violent", username: "ana" }),
    ).toEqual({ kind: "picture", reason: "violent", username: "ana" });
  });

  it("leaves out anything it cannot read", () => {
    expect(reportNotice({})).toBeNull();
    expect(
      reportNotice({ kind: "list", reason: "spam", username: "ana" }),
    ).toBeNull();
    expect(
      reportNotice({ kind: "user", reason: "nope", username: "ana" }),
    ).toBeNull();
    expect(reportNotice({ kind: "user", reason: "spam" })).toBeNull();
  });
});

describe("warningNotice", () => {
  it("reads the kind and the reason, and nothing else", () => {
    expect(
      warningNotice({
        kind: "picture",
        reason: "violent",
        reporter: "ana",
        pictureUrl: "https://img.clerk.com/x",
      }),
    ).toEqual({ kind: "picture", reason: "violent" });
  });

  it("leaves out anything it cannot read", () => {
    expect(warningNotice({})).toBeNull();
    expect(warningNotice({ kind: "list", reason: "spam" })).toBeNull();
    expect(warningNotice({ kind: "user", reason: "nope" })).toBeNull();
    expect(warningNotice({ kind: "user" })).toBeNull();
  });

  it("has a type of its own, which the table of notifications allows", () => {
    expect(warningType).toBe("moderation.warning");
  });
});

describe("the report of a review (ADR-057)", () => {
  const review = (fields: Record<string, string>) =>
    reviewReportFormSchema.safeParse({
      intent: "report",
      kind: "review",
      ...fields,
    });

  // Written by hand: what the owner agreed, with an unmarked spoiler first.
  it("has the agreed reasons", () => {
    expect(reasonsOf("review")).toEqual([
      "spoiler",
      "spam",
      "harassment",
      "hate",
      "sexual_content",
      "other",
    ]);
  });

  it("needs the details for a spoiler and for another reason, not for the rest", () => {
    for (const reason of ["spoiler", "other"]) {
      const parsed = review({ reason });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("details_required");
      expect(review({ reason, details: "Revela el final." }).success).toBe(
        true,
      );
    }
    expect(review({ reason: "spam" }).success).toBe(true);
  });

  it("is refused with a reason of another kind, and from the form of a profile", () => {
    expect(review({ reason: "impersonation" }).success).toBe(false);
    expect(
      reportFormSchema.safeParse({
        intent: "report",
        kind: "review",
        reason: "spam",
      }).success,
    ).toBe(false);
    expect(isProfileReportKind("review")).toBe(false);
    expect(isProfileReportKind("picture")).toBe(true);
  });

  it("is a kind a warning and a report notice can name", () => {
    expect(warningNotice({ kind: "review", reason: "spoiler" })).toEqual({
      kind: "review",
      reason: "spoiler",
    });
    expect(
      reportNotice({ kind: "review", reason: "hate", username: "ana" }),
    ).toEqual({ kind: "review", reason: "hate", username: "ana" });
  });
});

describe("the notice of a review a moderator acted on", () => {
  const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

  it("reads the title, its id and the reason", () => {
    expect(
      reviewModerationNotice({ mediaId, title: "Frieren", reason: "spoiler" }),
    ).toEqual({ mediaId, title: "Frieren", reason: "spoiler" });
  });

  it("drops a reason it does not know and refuses a payload with no title or a bad id", () => {
    expect(
      reviewModerationNotice({ mediaId, title: "Frieren", reason: "x" }),
    ).toEqual({ mediaId, title: "Frieren", reason: null });
    expect(reviewModerationNotice({ mediaId, title: "" })).toBeNull();
    expect(
      reviewModerationNotice({ mediaId: "../admin", title: "Frieren" }),
    ).toBeNull();
  });
});
