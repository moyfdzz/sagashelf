import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as client from "~/lib/review-limits";
import * as server from "~server/reviews/rules";

describe("the limits of a review (SAG-22)", () => {
  it("are the same in the form and on the server", () => {
    expect(client.reviewMinLength).toBe(server.reviewMinLength);
    expect(client.reviewMaxLength).toBe(server.reviewMaxLength);
  });

  it("are the ones of the check constraint of the database", () => {
    const schema = readFileSync("server/db/schema/reviews.ts", "utf8");
    expect(schema).toContain(
      `BETWEEN ${server.reviewMinLength} AND ${server.reviewMaxLength}`,
    );
  });

  it.each([
    " Una 🎬 reseña\r\ncon salto ",
    // Characters the server takes out, alone and between words (SAG-191).
    "a\u200Bb \u202Ec\u0000d \uFEFF \u2060e\uD800",
    "\u200B texto \u200B",
    // Joiners stay in a long text, and count.
    "a\u200Db\u200Cc",
    // Nothing to see counts as empty.
    "\u200D \u200C \u3164 \u2800",
  ])("count %j the same way", (body) => {
    expect(client.reviewLength(body)).toBe(
      server.reviewLength(server.normalizeReviewBody(body)),
    );
  });
});
