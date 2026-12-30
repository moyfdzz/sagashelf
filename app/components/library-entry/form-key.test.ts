import { describe, expect, it } from "vitest";

import { entryFormKey } from "./form-key";

const saved = {
  mediaId: "0b0e3a52-6f1c-4d58-9c58-0d7f6f1f0a11",
  status: "in_progress" as const,
  progress: 3,
  progressUnit: null,
  progressTotal: null,
  score: 8,
  startedAt: "2026-12-01",
  finishedAt: null,
  notes: "Una nota",
  visibility: "public" as const,
  notifyNewEpisodes: false,
  favorite: false,
  pinned: false,
};

describe("entryFormKey", () => {
  it.each([
    ["the favorite", { favorite: true }],
    ["the pin", { favorite: true, pinned: true }],
    ["the alerts", { notifyNewEpisodes: true }],
  ])("stays the same when only %s changes", (_name, change) => {
    expect(entryFormKey({ ...saved, ...change })).toBe(entryFormKey(saved));
  });

  it.each([
    ["status", { status: "completed" as const }],
    ["progress", { progress: 4 }],
    ["progressUnit", { progressUnit: "chapters" as const }],
    ["progressTotal", { progressTotal: 120 }],
    ["score", { score: null }],
    ["startedAt", { startedAt: "2026-12-02" }],
    ["finishedAt", { finishedAt: "2026-12-30" }],
    ["notes", { notes: "Otra nota" }],
    ["visibility", { visibility: "private" as const }],
  ])("changes when the saved %s changes", (_name, change) => {
    expect(entryFormKey({ ...saved, ...change })).not.toBe(entryFormKey(saved));
  });

  it("tells a value apart from the same value in the next field", () => {
    expect(
      entryFormKey({ ...saved, startedAt: null, finishedAt: "x" }),
    ).not.toBe(entryFormKey({ ...saved, startedAt: "x", finishedAt: null }));
  });
});
