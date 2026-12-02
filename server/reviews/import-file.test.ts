import { describe, expect, it } from "vitest";

import { parseReviewFile } from "./import-file";
import { maxReviewImportBytes, maxReviewsPerImport } from "./import-limits";

const now = new Date("2026-11-22T12:00:00.000Z");
const body = "Una reseña con algo de sustancia sobre la historia. ".repeat(12);

const review = (fields: Record<string, unknown> = {}) => ({
  title: "Matrix",
  source: { provider: "tmdb", id: "movie/603" },
  body,
  spoiler: false,
  visibility: "public",
  removed: false,
  createdAt: "2024-03-01T10:00:00.000Z",
  updatedAt: "2024-03-02T10:00:00.000Z",
  ...fields,
});

const fileOf = (reviews: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ schemaVersion: 1, reviews, ...extra });

const parse = (text: string) => parseReviewFile(text, now);

describe("parseReviewFile", () => {
  it("reads a review of the file with the text trimmed and the dates kept", () => {
    expect(
      parse(fileOf([review({ body: `\r\n${body}\r\n`, spoiler: true })])),
    ).toEqual({
      ok: true,
      value: {
        reviews: [
          {
            key: "tmdb:movie/603",
            title: "Matrix",
            source: { provider: "tmdb", id: "movie/603" },
            body: body.trim(),
            spoiler: true,
            visibility: "public",
            createdAt: "2024-03-01T10:00:00.000Z",
            updatedAt: "2024-03-02T10:00:00.000Z",
          },
        ],
        skipped: [],
      },
    });
  });

  it("reads the reviews of the full copy and ignores everything else in it", () => {
    const parsed = parse(
      fileOf([review()], {
        profile: { username: "someone" },
        libraryEntries: [{ title: "x" }],
      }),
    );
    expect(parsed.ok && parsed.value.reviews.length).toBe(1);
  });

  it("refuses a file that is not ours, of another version or too big", () => {
    expect(parse("not json")).toEqual({ ok: false, error: "invalid_file" });
    expect(parse(JSON.stringify({ schemaVersion: 1 }))).toEqual({
      ok: false,
      error: "invalid_file",
    });
    expect(parse(JSON.stringify({ schemaVersion: 2, reviews: [] }))).toEqual({
      ok: false,
      error: "unsupported_version",
    });
    expect(parse(" ".repeat(maxReviewImportBytes + 1))).toEqual({
      ok: false,
      error: "invalid_file",
    });
  });

  it("refuses more reviews than one import takes, not counting the removed ones", () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        review({ source: { provider: "tmdb", id: String(i) } }),
      );
    expect(parse(fileOf(many(maxReviewsPerImport + 1)))).toEqual({
      ok: false,
      error: "too_many",
    });
    const parsed = parse(
      fileOf([...many(maxReviewsPerImport), review({ removed: true })]),
    );
    expect(parsed.ok && parsed.value.reviews.length).toBe(maxReviewsPerImport);
  });

  it("lists each review it leaves out, with the reason, and keeps the rest", () => {
    const source = (id: string) => ({ source: { provider: "tmdb", id } });
    const parsed = parse(
      fileOf([
        review({ ...source("1"), title: "Removed", removed: true }),
        review({ title: "No source", source: undefined }),
        review({ ...source("2"), title: "Bad date", createdAt: "yesterday" }),
        review({
          ...source("3"),
          title: "Future",
          createdAt: "2026-12-01T00:00:00.000Z",
        }),
        review({ ...source("4"), title: "Short", body: "Too short." }),
        review({ ...source("5"), title: "Long", body: "a".repeat(5001) }),
        review({ ...source("6"), title: "Link", body: `${body} www.spam.com` }),
        review({ ...source("7"), title: "Bad source", source: { id: 1 } }),
        review({ ...source("8"), title: "Good" }),
        review({ ...source("8"), title: "Again" }),
      ]),
    );
    expect(parsed.ok && parsed.value.skipped).toEqual([
      { title: "Removed", reason: "removed" },
      { title: "No source", reason: "no_source" },
      { title: "Bad date", reason: "invalid" },
      { title: "Future", reason: "invalid" },
      { title: "Short", reason: "too_short" },
      { title: "Long", reason: "too_long" },
      { title: "Link", reason: "link" },
      { title: "Bad source", reason: "invalid" },
      { title: "Again", reason: "duplicate" },
    ]);
    expect(parsed.ok && parsed.value.reviews.map((one) => one.title)).toEqual([
      "Good",
    ]);
  });

  it("reads an unknown level as private and a missing spoiler mark as none", () => {
    const parsed = parse(
      fileOf([review({ visibility: "everyone", spoiler: "yes" })]),
    );
    expect(parsed.ok && parsed.value.reviews[0]).toMatchObject({
      visibility: "private",
      spoiler: false,
    });
  });

  it("does not trust an edit date that is missing, before the review or in the future", () => {
    const edited = (updatedAt: unknown) => {
      const parsed = parse(fileOf([review({ updatedAt })]));
      return parsed.ok ? parsed.value.reviews[0]?.updatedAt : null;
    };
    expect(edited(null)).toBe("2024-03-01T10:00:00.000Z");
    expect(edited("2020-01-01T00:00:00.000Z")).toBe("2024-03-01T10:00:00.000Z");
    expect(edited("2027-01-01T00:00:00.000Z")).toBe("2024-03-01T10:00:00.000Z");
    expect(edited("2025-01-01T00:00:00+02:00")).toBe(
      "2024-12-31T22:00:00.000Z",
    );
  });

  it.each([
    "0000-06-01T00:00:00Z",
    // The year 1 in its own zone, but the year 0 in UTC.
    "0001-01-01T00:00:00+05:00",
    // No review was written in the app before the year 2000.
    "1999-12-31T23:59:59Z",
  ])(
    "leaves out a review written before the year 2000, %s (SAG-274)",
    (createdAt) => {
      const parsed = parse(
        fileOf([
          review({ title: "Too old", createdAt }),
          review({
            source: { provider: "tmdb", id: "2" },
            createdAt: "2000-01-01T00:00:00Z",
            updatedAt: "0000-06-01T00:00:00Z",
          }),
        ]),
      );

      expect(parsed.ok && parsed.value.skipped).toEqual([
        { title: "Too old", reason: "invalid" },
      ]);
      expect(parsed.ok && parsed.value.reviews).toMatchObject([
        {
          createdAt: "2000-01-01T00:00:00.000Z",
          updatedAt: "2000-01-01T00:00:00.000Z",
        },
      ]);
    },
  );

  it("takes a title that is not text as untitled", () => {
    const parsed = parse(fileOf([review({ title: 5, removed: true })]));
    expect(parsed.ok && parsed.value.skipped).toEqual([
      { title: "", reason: "removed" },
    ]);
  });
});
