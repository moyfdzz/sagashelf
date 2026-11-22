import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReviewRow } from "../db/review-import";
import type { ReviewToImport } from "./import-file";
import { previewReviewImport, runReviewImport } from "./import";

const mocks = vi.hoisted(() => ({
  judge: vi.fn(),
  import: vi.fn(),
  next: vi.fn(),
}));

vi.mock("../db/review-import", () => ({
  judgeReviews: mocks.judge,
  importReviews: mocks.import,
  nextReviewImportAt: mocks.next,
}));

const db = { execute: vi.fn() };
const body = (seed: string) =>
  `${seed}. ${"Una reseña con algo de sustancia sobre la historia. ".repeat(12)}`;

const review = (
  id: string,
  fields: Partial<ReviewToImport> = {},
): ReviewToImport => ({
  key: `tmdb:${id}`,
  title: `Title ${id}`,
  source: { provider: "tmdb", id },
  body: body(id),
  spoiler: false,
  visibility: "public",
  createdAt: "2024-03-01T10:00:00.000Z",
  updatedAt: "2024-03-01T10:00:00.000Z",
  ...fields,
});

const sentRows = (mock: typeof mocks.judge) =>
  (mock.mock.calls[0]?.[2] ?? []) as ReviewRow[];

beforeEach(() => {
  mocks.judge.mockReset();
  mocks.import.mockReset();
  mocks.next.mockReset().mockResolvedValue(null);
});

describe("previewReviewImport", () => {
  it("counts what would go in, by level, and lists every review left out in file order", async () => {
    mocks.judge.mockImplementation(async (_db, _user, rows: ReviewRow[]) =>
      rows.map((row) => ({
        key: row.key,
        verdict:
          row.id === "3" ? "exists" : row.id === "4" ? "duplicate_text" : "ok",
      })),
    );
    const parsed = {
      reviews: [
        review("1"),
        review("2", { visibility: "friends" }),
        review("3"),
        // The same text as the first: the database decides, with the fingerprint of each.
        review("4", { body: body("1") }),
        review("5", { visibility: "private" }),
      ],
      skipped: [{ title: "Gone", reason: "removed" as const }],
    };

    const preview = await previewReviewImport(db, "user-1", parsed);

    expect(preview).toEqual({
      add: 3,
      skipped: [
        { title: "Gone", reason: "removed" },
        { title: "Title 3", reason: "exists" },
        { title: "Title 4", reason: "duplicate_text" },
      ],
      shared: { public: 1, friends: 1 },
      nextAt: null,
    });
    const sent = sentRows(mocks.judge);
    expect(sent.map((row) => row.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(sent[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(sent[3]?.fingerprint).toBe(sent[0]?.fingerprint);
  });

  it("says when the person may import again", async () => {
    mocks.judge.mockResolvedValue([]);
    mocks.next.mockResolvedValue(new Date("2026-11-23T10:00:00.000Z"));

    const preview = await previewReviewImport(db, "user-1", {
      reviews: [],
      skipped: [],
    });
    expect(preview.nextAt).toBe("2026-11-23T10:00:00.000Z");
  });
});

describe("runReviewImport", () => {
  it("makes every review private unless the person keeps the levels of the file", async () => {
    mocks.import.mockResolvedValue({
      status: "imported",
      imported: 2,
      judged: [],
    });
    const parsed = {
      reviews: [review("1"), review("2", { visibility: "friends" })],
      skipped: [],
    };

    await runReviewImport(db, "user-1", parsed, false);
    await runReviewImport(db, "user-1", parsed, true);

    const levels = (call: number) =>
      (mocks.import.mock.calls[call]?.[2] as ReviewRow[]).map(
        (row) => row.visibility,
      );
    expect(levels(0)).toEqual(["private", "private"]);
    expect(levels(1)).toEqual(["public", "friends"]);
    // One new event id per review, never two the same.
    const eventIds = mocks.import.mock.calls[0]?.[3] as string[];
    expect(new Set(eventIds).size).toBe(2);
  });

  it("answers what was written and what was left out", async () => {
    mocks.import.mockResolvedValue({
      status: "imported",
      imported: 1,
      judged: [
        { key: "tmdb:1", verdict: "ok" },
        { key: "tmdb:2", verdict: "not_started" },
      ],
    });

    expect(
      await runReviewImport(
        db,
        "user-1",
        { reviews: [review("1"), review("2")], skipped: [] },
        false,
      ),
    ).toEqual({
      status: "imported",
      imported: 1,
      skipped: [{ title: "Title 2", reason: "not_started" }],
    });
  });

  it("answers when the person may import again after a refusal for the day", async () => {
    mocks.import.mockResolvedValue({ status: "too_soon" });
    mocks.next.mockResolvedValue(new Date("2026-11-23T10:00:00.000Z"));

    expect(
      await runReviewImport(
        db,
        "user-1",
        { reviews: [review("1")], skipped: [] },
        false,
      ),
    ).toEqual({ status: "too_soon", nextAt: "2026-11-23T10:00:00.000Z" });
  });
});
