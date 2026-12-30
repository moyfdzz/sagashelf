import { describe, expect, it } from "vitest";

import { contactFormSchema } from "../account/contact-schema";
import { profileUpdateSchema } from "../account/profile-schema";
import {
  reportFormSchema,
  reviewReportFormSchema,
} from "../account/report-schema";
import { planClerkEvent } from "../auth/clerk-user";
import { customActionSchema, customFieldsSchema } from "../custom/schema";
import { parseImportFile } from "../library/import-file";
import { libraryActionSchema } from "../library/schema";
import {
  createListSchema,
  noteItemSchema,
  saveListSchema,
} from "../lists/schema";
import { moderationActionSchema } from "../moderation/panel-schema";
import { parseReviewFile } from "../reviews/import-file";
import { normalizeReviewBody } from "../reviews/rules";
import { createSagaSchema, sagaActionSchema } from "../sagas/admin-schema";
import { suggestionFormSchema } from "../sagas/suggestion-schema";

// SAG-191: every free text that is stored goes through the same cleaner. The characters nobody
// sees are written as escapes, so a reader of this file can see them.

/** A null character, a right-to-left override and half of a surrogate pair. */
const dirty = "a\u0000\u202Eb\uD800c";
/** Nothing here can be seen: a zero width space, a word joiner and the Hangul filler. */
const invisible = "\u200B\u2060\u3164";
const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
const rainbowFlag = "\u{1F3F3}\uFE0F\u200D\u{1F308}";
const ordinary = `Ana María 田中 ${family} ${rainbowFlag}`;

const longReview = "Una reseña con algo de sustancia sobre la historia. "
  .repeat(12)
  .trim();

const media = "0190f5a4-7b1c-7d3e-8f00-000000000001";

const list = {
  intent: "create",
  title: "List",
  description: "",
  visibility: "private",
};

const editor = {
  intent: "save",
  version: "2026-11-01 10:00:00",
  status: "completed",
  progress: "0",
  score: "",
  startedAt: "",
  finishedAt: "",
  notes: "",
  visibility: "private",
};

const entry = (fields: Record<string, unknown>) => ({
  title: "Title",
  source: { provider: "tmdb", id: "movie/603" },
  status: "completed",
  progress: 0,
  score: null,
  startedAt: null,
  finishedAt: null,
  notes: null,
  viewings: [],
  ...fields,
});

function libraryFile(entries: unknown[]) {
  const result = parseImportFile(
    JSON.stringify({ schemaVersion: 1, libraryEntries: entries }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const importedEntry = (fields: Record<string, unknown>) =>
  libraryFile([entry(fields)]).entries[0]?.entry;

function reviewFile(fields: Record<string, unknown>) {
  const result = parseReviewFile(
    JSON.stringify({
      schemaVersion: 1,
      reviews: [
        {
          title: "Matrix",
          source: { provider: "tmdb", id: "movie/603" },
          body: longReview,
          createdAt: "2024-03-01T10:00:00.000Z",
          ...fields,
        },
      ],
    }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

type Read = (text: string) => unknown;

/** Reads one field of a schema; a refused form answers "refused". */
function field(
  schema: { safeParse: (input: unknown) => unknown },
  form: Record<string, unknown>,
  name: string,
): Read {
  return (text) => {
    const result = schema.safeParse({ ...form, [name]: text }) as
      { success: true; data: Record<string, unknown> } | { success: false };
    return result.success ? result.data[name] : "refused";
  };
}

/** The display name that a new account brings from the account provider. */
function accountName(firstName: string) {
  const operation = planClerkEvent({
    type: "user.created",
    timestamp: 1_700_000_000_000,
    data: {
      id: "user_1",
      username: "someone",
      first_name: firstName,
      primary_email_address_id: "email_1",
      email_addresses: [
        {
          id: "email_1",
          email_address: "someone@example.test",
          verification: { status: "verified" },
        },
      ],
    },
  });
  if (operation.kind !== "upsert") throw new Error(operation.kind);
  return operation.user.displayName;
}

/** Every field, and what it answers for a text with nothing to see. */
const fields: [string, Read, unknown][] = [
  ["the name of a new account", accountName, null],
  [
    "the title of a new list",
    field(createListSchema, list, "title"),
    "refused",
  ],
  [
    "the title of a saved list",
    field(saveListSchema, { ...list, intent: "save" }, "title"),
    "refused",
  ],
  [
    "the title of a new custom title (SAG-19)",
    field(customFieldsSchema, { kind: "book", year: "", parts: "" }, "title"),
    "refused",
  ],
  [
    "the title of a saved custom title (SAG-19)",
    field(
      customActionSchema,
      { intent: "save", kind: "book", year: "", parts: "" },
      "title",
    ),
    "refused",
  ],
  [
    "the description of a list",
    field(createListSchema, list, "description"),
    null,
  ],
  [
    "the note of a title in a list",
    field(noteItemSchema, { intent: "note_item", mediaId: media }, "note"),
    null,
  ],
  [
    "the message of the contact form",
    field(contactFormSchema, { kind: "help" }, "body"),
    "refused",
  ],
  [
    "the details of a report of a profile",
    field(
      reportFormSchema,
      { intent: "report", kind: "user", reason: "spam" },
      "details",
    ),
    "",
  ],
  [
    "the details of a report of a review",
    field(
      reviewReportFormSchema,
      { intent: "report", kind: "review", reason: "spam" },
      "details",
    ),
    "",
  ],
  [
    "the work suggested for a saga (SAG-93)",
    field(suggestionFormSchema, {}, "work"),
    "refused",
  ],
  [
    "the note of a work suggested for a saga (SAG-93)",
    field(suggestionFormSchema, { work: "Dune Messiah" }, "note"),
    "",
  ],
  [
    "the notes of a library entry",
    field(libraryActionSchema, editor, "notes"),
    null,
  ],
  [
    "the notes of a viewing",
    field(
      libraryActionSchema,
      { intent: "viewing_add", viewStartedOn: "", viewFinishedOn: "" },
      "viewNotes",
    ),
    null,
  ],
  [
    "the title of an imported entry",
    (text) => importedEntry({ title: text })?.title,
    "",
  ],
  [
    "the notes of an imported entry",
    (text) => importedEntry({ notes: text })?.notes,
    null,
  ],
  [
    "the notes of an imported viewing",
    (text) =>
      importedEntry({ viewings: [{ notes: text }] })?.viewings[0]?.notes,
    null,
  ],
  [
    "the title of an imported review",
    (text) => reviewFile({ title: text }).reviews[0]?.title,
    "",
  ],
  [
    "the Spanish name of a new saga",
    field(createSagaSchema, { intent: "create", titleEn: "Saga" }, "titleEs"),
    "refused",
  ],
  [
    "the English name of a new saga",
    field(createSagaSchema, { intent: "create", titleEs: "Saga" }, "titleEn"),
    "refused",
  ],
  [
    "the Spanish name of a renamed saga",
    field(sagaActionSchema, { intent: "rename", titleEn: "Saga" }, "titleEs"),
    "refused",
  ],
  [
    "the English name of a renamed saga",
    field(sagaActionSchema, { intent: "rename", titleEs: "Saga" }, "titleEn"),
    "refused",
  ],
  [
    "the internal note of a warning to a person",
    field(
      moderationActionSchema,
      { intent: "warn_person", username: "someone", reason: "spam" },
      "note",
    ),
    null,
  ],
  [
    "the internal note of a suspension of a person",
    field(
      moderationActionSchema,
      { intent: "suspend_person", username: "someone" },
      "note",
    ),
    null,
  ],
  [
    "the internal note of a ban of a person",
    field(
      moderationActionSchema,
      { intent: "ban_person", username: "someone" },
      "note",
    ),
    null,
  ],
];

describe.each(fields)("%s", (_name, read, empty) => {
  it("loses the characters that are not text", () => {
    expect(read(dirty)).toBe("abc");
  });

  it("is empty when there is nothing to see", () => {
    expect(read(invisible)).toBe(empty);
  });

  it("keeps ordinary text and emoji as they are", () => {
    expect(read(ordinary)).toBe(ordinary);
  });
});

describe("what a refused or cut text answers", () => {
  it("asks for the details when the ones sent cannot be seen", () => {
    const result = reportFormSchema.safeParse({
      intent: "report",
      kind: "user",
      reason: "other",
      details: invisible,
    });

    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "details_required",
    ]);
  });

  it("looks for an imported anime by a clean name, and drops one with none", () => {
    const match = (title: string) => ({
      ...entry({ source: undefined }),
      match: { kind: "tv", title, year: 2014 },
    });

    expect(
      libraryFile([match(dirty)]).toMatch.map((one) => one.entry.match.title),
    ).toEqual(["abc"]);
    expect(libraryFile([match(invisible)]).skipped).toMatchObject([
      { reason: "invalid" },
    ]);
  });

  it("never lists half of an emoji for a title that was cut", () => {
    // The emoji takes the places 300 and 301, so a cut at 300 falls inside it.
    const title = `${"a".repeat(299)}\u{1F3AC}`;
    const cut = "a".repeat(299);

    expect(libraryFile([entry({ title, source: undefined })]).skipped).toEqual([
      { title: cut, reason: "no_source" },
    ]);
    expect(reviewFile({ title, source: undefined }).skipped).toEqual([
      { title: cut, reason: "no_source" },
    ]);
  });

  it("never keeps half of an emoji of a long account name", () => {
    expect(accountName(`${"a".repeat(99)}\u{1F3AC}`)).toBe("a".repeat(99));
  });

  it("cleans the text of a review, written or imported", () => {
    expect(normalizeReviewBody(`${longReview} ${dirty}`)).toBe(
      `${longReview} abc`,
    );
    expect(
      reviewFile({ body: `${longReview} ${dirty}` }).reviews[0]?.body,
    ).toBe(`${longReview} abc`);
    expect(normalizeReviewBody(`${longReview}\n${ordinary}`)).toBe(
      `${longReview}\n${ordinary}`,
    );
  });

  it("keeps the compound emoji of a name and of a bio (they were taken apart)", () => {
    expect(
      profileUpdateSchema.parse({ displayName: ordinary, bio: ordinary }),
    ).toMatchObject({ displayName: ordinary, bio: ordinary });
  });
});
