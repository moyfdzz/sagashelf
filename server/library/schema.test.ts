import { describe, expect, it } from "vitest";

import {
  addEntrySchema,
  libraryActionSchema,
  libraryQuerySchema,
} from "./schema";
import { notesMaxLength, searchMaxLength } from "./values";

const valid = {
  intent: "save",
  version: "2026-11-01 10:00:00.123456",
  status: "in_progress",
  progress: "3",
  score: "8",
  startedAt: "2026-01-02",
  finishedAt: "",
  notes: "  una nota  ",
  visibility: "private",
};

describe("libraryActionSchema", () => {
  it("reads the form of the editor", () => {
    expect(libraryActionSchema.parse(valid)).toEqual({
      intent: "save",
      version: "2026-11-01 10:00:00.123456",
      status: "in_progress",
      progress: 3,
      progressUnit: null,
      progressTotal: null,
      score: 8,
      startedAt: "2026-01-02",
      finishedAt: null,
      notes: "una nota",
      visibility: "private",
    });
  });

  it("takes the version of the entry as Postgres writes a time, and nothing else (SAG-365)", () => {
    const withVersion = (version: unknown) =>
      libraryActionSchema.safeParse({ ...valid, version }).success;

    // A whole second has no fraction, and the zeros at the end of one are not written.
    for (const version of [
      "2026-11-01 10:00:00",
      "2026-11-01 10:00:00.5",
      "2026-11-01 10:00:00.123456",
    ]) {
      expect(withVersion(version)).toBe(true);
    }
    for (const version of [
      undefined,
      "",
      "2026-11-01",
      "2026-11-01T10:00:00.123456",
      "2026-11-01 10:00:00.123456Z",
      "2026-11-01 10:00:00.1234567",
      " 2026-11-01 10:00:00",
      "2026-11-01 10:00:00\n",
      "2026-11-01 10:00:00' OR '1'='1",
    ]) {
      expect(withVersion(version)).toBe(false);
    }
  });

  it("reads empty fields as no value", () => {
    const parsed = libraryActionSchema.parse({
      ...valid,
      score: "",
      startedAt: "",
      notes: "   ",
    });

    expect(parsed).toMatchObject({
      score: null,
      startedAt: null,
      notes: null,
    });
  });

  it("reads a form that leaves out the finish date, which the page does while the title is not completed", () => {
    const withoutFinish = { ...valid, finishedAt: undefined };

    expect(libraryActionSchema.parse(withoutFinish)).toMatchObject({
      finishedAt: null,
    });
  });

  it("reads the unit and the total of a book or a manga", () => {
    expect(
      libraryActionSchema.parse({
        ...valid,
        progressUnit: "pages",
        progressTotal: "320",
      }),
    ).toMatchObject({ progressUnit: "pages", progressTotal: 320 });
  });

  it("reads an empty total as none", () => {
    expect(
      libraryActionSchema.parse({
        ...valid,
        progressUnit: "chapters",
        progressTotal: "",
      }),
    ).toMatchObject({ progressUnit: "chapters", progressTotal: null });
  });

  it.each([
    ["a unit that does not exist", { progressUnit: "leagues" }],
    ["a total of zero", { progressTotal: "0" }],
    ["a negative total", { progressTotal: "-5" }],
    ["a total with decimals", { progressTotal: "1.5" }],
    ["a total above the limit", { progressTotal: "100001" }],
  ])("refuses %s", (_name, change) => {
    expect(libraryActionSchema.safeParse({ ...valid, ...change }).success).toBe(
      false,
    );
  });

  it("reads the two short forms", () => {
    expect(libraryActionSchema.parse({ intent: "remove" })).toEqual({
      intent: "remove",
    });
    expect(libraryActionSchema.parse({ intent: "rewatch" })).toEqual({
      intent: "rewatch",
    });
  });

  it.each([
    ["an unknown status", { status: "watching" }],
    ["a negative progress", { progress: "-1" }],
    ["a progress with decimals", { progress: "1.5" }],
    ["a progress that is not a number", { progress: "abc" }],
    ["a progress with too many digits", { progress: "1000000" }],
    ["a progress above the limit", { progress: "100001" }],
    ["a score of 0", { score: "0" }],
    ["a score of 11", { score: "11" }],
    ["a score with half points", { score: "7.5" }],
    ["a date that does not exist", { startedAt: "2026-02-30" }],
    ["a date in another format", { startedAt: "02/01/2026" }],
    // Postgres has no year 0 (SAG-274).
    ["a start in the year 0", { startedAt: "0000-01-01" }],
    ["a finish in the year 0", { finishedAt: "0000-01-01" }],
    ["an unknown visibility", { visibility: "everyone" }],
  ])("refuses %s", (_name, change) => {
    expect(libraryActionSchema.safeParse({ ...valid, ...change }).success).toBe(
      false,
    );
  });

  it("refuses notes over the limit, counting characters and not code units", () => {
    expect(
      libraryActionSchema.safeParse({
        ...valid,
        notes: "😀".repeat(notesMaxLength),
      }).success,
    ).toBe(true);
    const tooLong = libraryActionSchema.safeParse({
      ...valid,
      notes: "a".repeat(notesMaxLength + 1),
    });

    expect(tooLong.success).toBe(false);
    expect(tooLong.error?.issues[0]?.message).toBe("notes_too_long");
  });

  it("refuses a field the form does not have, and an unknown intent", () => {
    expect(
      libraryActionSchema.safeParse({ ...valid, userId: "someone-else" })
        .success,
    ).toBe(false);
    expect(
      libraryActionSchema.safeParse({ intent: "remove", status: "planned" })
        .success,
    ).toBe(false);
    expect(
      libraryActionSchema.safeParse({ intent: "drop-table" }).success,
    ).toBe(false);
    expect(libraryActionSchema.safeParse({}).success).toBe(false);
  });
});

describe("the form of an earlier viewing", () => {
  const viewing = {
    intent: "viewing_add",
    viewStartedOn: "2025-05-01",
    viewFinishedOn: "",
    viewNotes: "",
  };

  it("takes a day from the year 1", () => {
    expect(
      libraryActionSchema.parse({ ...viewing, viewStartedOn: "0001-01-01" }),
    ).toMatchObject({ viewStartedOn: "0001-01-01" });
  });

  it.each(["viewStartedOn", "viewFinishedOn"])(
    "refuses the year 0 in %s, which Postgres cannot store (SAG-274)",
    (field) => {
      expect(
        libraryActionSchema.safeParse({
          ...viewing,
          viewStartedOn: "",
          [field]: "0000-01-01",
        }).success,
      ).toBe(false);
    },
  );
});

describe("addEntrySchema", () => {
  it("takes one title id", () => {
    const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

    expect(addEntrySchema.parse({ mediaId })).toEqual({ mediaId });
    expect(addEntrySchema.safeParse({ mediaId: "nope" }).success).toBe(false);
    expect(addEntrySchema.safeParse({ mediaId, userId: "x" }).success).toBe(
      false,
    );
  });
});

const firstPages = {
  favorites: 1,
  in_progress: 1,
  planned: 1,
  paused: 1,
  dropped: 1,
  completed: 1,
};

describe("libraryQuerySchema", () => {
  it("cuts the search by whole characters, never half of an emoji (SAG-189)", () => {
    const q = "x".repeat(searchMaxLength - 1) + "😀😀";

    expect(libraryQuerySchema.parse({ q }).q).toBe(
      "x".repeat(searchMaxLength - 1) + "😀",
    );
  });

  it("has defaults for an address with no filters", () => {
    expect(libraryQuerySchema.parse({})).toEqual({
      sort: "recent",
      pages: firstPages,
    });
  });

  it("reads the tab, the search, the filters, the sort, the view and the page of each section", () => {
    expect(
      libraryQuerySchema.parse({
        type: "anime",
        q: "  dune ",
        year: "2013",
        score: "8",
        sort: "score",
        view: "grid",
        completed_page: "3",
        planned_page: "2",
      }),
    ).toEqual({
      type: "anime",
      q: "dune",
      year: 2013,
      score: 8,
      sort: "score",
      view: "grid",
      pages: { ...firstPages, completed: 3, planned: 2 },
    });
  });

  it("reads `rated` as an exact score from 1 to 10, and ignores anything else (SAG-61)", () => {
    expect(libraryQuerySchema.parse({ rated: "6" }).rated).toBe(6);
    expect(libraryQuerySchema.parse({ rated: "10" }).rated).toBe(10);
    for (const rated of ["0", "11", "7.5", "none", "", "-1", " 6"]) {
      expect(libraryQuerySchema.parse({ rated }).rated).toBeUndefined();
    }
  });

  it("reads `genre` as a key of the list of genres, and ignores anything else (SAG-86)", () => {
    expect(libraryQuerySchema.parse({ genre: "action" }).genre).toBe("action");
    expect(libraryQuerySchema.parse({ genre: "sci_fi" }).genre).toBe("sci_fi");
    for (const genre of [
      "",
      "Action",
      "sci-fi",
      "nope",
      " action",
      "action,drama",
    ]) {
      expect(libraryQuerySchema.parse({ genre }).genre).toBeUndefined();
    }
  });

  it("reads `none` as the entries that were never scored, and a number as a minimum", () => {
    expect(libraryQuerySchema.parse({ score: "none" }).score).toBe("none");
    expect(libraryQuerySchema.parse({ score: "10" }).score).toBe(10);
    expect(libraryQuerySchema.parse({ score: "1" }).score).toBe(1);
  });

  it.each([
    "NONE",
    "None",
    "nonee",
    " none",
    "none ",
    "null",
    "0",
    "11",
    "-1",
    "7.5",
    "",
  ])("ignores the score %j, which is not none and not a minimum", (score) => {
    expect(libraryQuerySchema.parse({ score }).score).toBeUndefined();
  });

  it("ignores a value that is not valid instead of failing", () => {
    expect(
      libraryQuerySchema.parse({
        type: "custom",
        q: "   ",
        year: "20x3",
        score: "11",
        sort: "random",
        view: "table",
        completed_page: "0",
        paused_page: "abc",
        status: "completed",
        page: "4",
      }),
    ).toEqual({ sort: "recent", pages: firstPages });
  });

  it("reads the visibility, and ignores one that is not a level", () => {
    for (const visibility of ["public", "friends", "private"]) {
      expect(libraryQuerySchema.parse({ visibility }).visibility).toBe(
        visibility,
      );
    }
    for (const visibility of ["everyone", "PUBLIC", "", "1"]) {
      expect(
        libraryQuerySchema.parse({ visibility }).visibility,
      ).toBeUndefined();
    }
  });

  it("cuts a search that is too long", () => {
    expect(libraryQuerySchema.parse({ q: "a".repeat(500) }).q).toHaveLength(
      searchMaxLength,
    );
  });
});

describe("the alerts switch of a title (SAG-101)", () => {
  it("reads a ticked box and an unticked one, which is not sent at all", () => {
    expect(
      libraryActionSchema.parse({ intent: "notify", notify: "on" }),
    ).toEqual({ intent: "notify", notify: "on" });
    expect(libraryActionSchema.parse({ intent: "notify" })).toEqual({
      intent: "notify",
    });
  });

  it.each([
    ["a value other than the one of the box", { notify: "off" }],
    ["a yes written out", { notify: "true" }],
    ["a number", { notify: "1" }],
    ["a field the form does not have", { status: "completed" }],
    ["the person", { userId: "someone-else" }],
  ])("refuses %s", (_name, extra) => {
    expect(
      libraryActionSchema.safeParse({ intent: "notify", ...extra }).success,
    ).toBe(false);
  });
});
