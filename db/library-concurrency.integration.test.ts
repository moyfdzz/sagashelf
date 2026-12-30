import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  addEntry,
  getEntry,
  removeEntry,
  rewatchEntry,
  saveEntry,
} from "../server/db/library";
import {
  applyStatus,
  applyStep,
  type EntryState,
} from "../server/library/rules";
import { saveEntryForm } from "../server/library/save-form";
import { libraryActionSchema } from "../server/library/schema";
import { updateEntry } from "../server/library/update-entry";
import { createTestDb } from "./test-database";
import { factories, restartEntry, setEntry } from "./test-helpers";

// SAG-174: a step, a status change and a save used to write the whole entry back from a read that
// could be old. These tests run on the real Postgres, where two statements really do overlap.

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

const watching: EntryState = {
  status: "in_progress",
  progress: 5,
  progressUnit: null,
  progressTotal: null,
  score: 8,
  startedAt: "2026-01-01",
  finishedAt: null,
  notes: "Primera nota",
  visibility: "public",
};

// A title with no episodes in the catalog has no end, so a step is never refused.
const context = (type: string) => ({
  totalEpisodes: 0,
  type,
  today: "2026-11-09",
});

async function entryOf(state: EntryState = watching) {
  const ana = await newUser();
  const media = await newMedia({
    type: "anime",
    title: "Ataque a los Titanes",
  });
  await addEntry(db, ana.id, media.id);
  await setEntry(db, ana.id, media.id, state);
  return { userId: ana.id, mediaId: media.id };
}

/** The entry as a caller reads it before a write: its state and its version. */
async function readOf(userId: string, mediaId: string) {
  const entry = await getEntry(db, userId, mediaId, "es");
  if (!entry) throw new Error("The entry was not created");
  return entry;
}

async function versionOf(userId: string, mediaId: string) {
  return (await readOf(userId, mediaId)).version;
}

const step = (current: { type: string } & EntryState) =>
  applyStep(current, context(current.type));

describe("saveEntry with the version it read", () => {
  it("writes when nothing changed, and refuses when the entry changed after the read", async () => {
    const { userId, mediaId } = await entryOf();
    const read = await readOf(userId, mediaId);

    expect(
      await saveEntry(db, userId, mediaId, { ...watching, progress: 6 }, read),
    ).toBe("saved");
    // The same old version a second time: the row has moved on.
    expect(
      await saveEntry(
        db,
        userId,
        mediaId,
        { ...watching, progress: 99, notes: "pisada" },
        read,
      ),
    ).toBe("conflict");

    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      progress: 6,
      notes: "Primera nota",
    });
  });

  it("matches a row written by the database itself, with microseconds", async () => {
    const { userId, mediaId } = await entryOf();
    await db.execute(
      sql`UPDATE library_entries SET updated_at = '2026-11-01 10:00:00.123456+00'`,
    );
    const read = await readOf(userId, mediaId);

    expect(read.version).toBe("2026-11-01 10:00:00.123456");
    expect(await saveEntry(db, userId, mediaId, watching, read)).toBe("saved");
  });

  it("says missing, not conflict, for an entry the person does not have", async () => {
    const { mediaId } = await entryOf();
    const beto = await newUser();

    expect(
      await saveEntry(db, beto.id, mediaId, watching, {
        ...watching,
        version: "2026-11-01 10:00:00",
      }),
    ).toBe("missing");
  });
});

// SAG-365: the editor used to compare the version it read itself while saving, so a form left open
// in another tab wrote over whatever was saved since and answered "saved". `saveEntryForm` is what
// the action of the entry page calls; the forms go through the schema of the action.
describe("the form of the editor, left open while the entry changed elsewhere", () => {
  const today = "2026-11-09";
  // Tab A opened a public entry with no notes and no score.
  const opened: EntryState = {
    ...watching,
    score: null,
    notes: null,
    visibility: "public",
  };

  /** What the browser sends for the editor of an anime, drawn with this version. */
  function formOf(version: string, fields: Record<string, string> = {}) {
    const parsed = libraryActionSchema.parse({
      intent: "save",
      version,
      status: "in_progress",
      progress: "5",
      score: "",
      startedAt: "2026-01-01",
      notes: "",
      visibility: "public",
      ...fields,
    });
    if (parsed.intent !== "save") throw new Error("Not the form of the editor");
    return parsed;
  }

  const eventsOf = async () =>
    (await db.execute(sql`SELECT count(*)::int AS events FROM activity`))
      .rows[0]?.events;

  it("writes nothing, and says what the page holds that is not what was saved on the phone", async () => {
    const { userId, mediaId } = await entryOf(opened);
    const drawnWith = await versionOf(userId, mediaId);
    // On the phone: notes, a score of 9 and "only me".
    await setEntry(db, userId, mediaId, {
      ...opened,
      score: 9,
      notes: "Escrito en el teléfono",
      visibility: "private",
    });
    const onThePhone = await readOf(userId, mediaId);
    const events = await eventsOf();

    // Back in tab A the person changes only the start date and saves.
    const result = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(drawnWith, { startedAt: "2026-01-03" }),
      today,
    );

    expect(result).toEqual({
      outcome: "stale",
      stale: {
        version: onThePhone.version,
        differs: ["score", "startedAt", "notes", "visibility"],
        typed: {
          status: "in_progress",
          progress: 5,
          progressUnit: null,
          progressTotal: null,
          score: null,
          startedAt: "2026-01-03",
          finishedAt: null,
          notes: null,
          visibility: "public",
        },
      },
    });
    // The row is as the phone left it, to the version: the private entry did not go public.
    expect(await readOf(userId, mediaId)).toEqual(onThePhone);
    expect(await eventsOf()).toBe(events);
  });

  it("writes when the same form is sent again with the version the refusal gave back", async () => {
    const { userId, mediaId } = await entryOf(opened);
    const drawnWith = await versionOf(userId, mediaId);
    await setEntry(db, userId, mediaId, { ...opened, notes: "Del teléfono" });
    const fields = { startedAt: "2026-01-03", notes: "De la pestaña" };

    const first = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(drawnWith, fields),
      today,
    );
    if (first.outcome !== "stale") throw new Error("Expected a stale form");
    const second = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(first.stale.version, fields),
      today,
    );

    expect(second).toEqual({ outcome: "saved" });
    expect(await readOf(userId, mediaId)).toMatchObject({
      startedAt: "2026-01-03",
      notes: "De la pestaña",
    });
  });

  it("saves an ordinary form, and a second one drawn with the version the first save left", async () => {
    const { userId, mediaId } = await entryOf(opened);

    const first = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(await versionOf(userId, mediaId), { score: "7" }),
      today,
    );
    // The page reads the entry again after a save, so the form takes its new version.
    const second = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(await versionOf(userId, mediaId), { score: "8", notes: "Otra" }),
      today,
    );

    expect([first, second]).toEqual([
      { outcome: "saved" },
      { outcome: "saved" },
    ]);
    expect(await readOf(userId, mediaId)).toMatchObject({
      score: 8,
      notes: "Otra",
    });
  });

  it("answers saved, and writes nothing more, when the same form is sent twice", async () => {
    const { userId, mediaId } = await entryOf(opened);
    const form = formOf(await versionOf(userId, mediaId), { score: "7" });

    const first = await saveEntryForm(db, userId, mediaId, form, today);
    const afterFirst = await readOf(userId, mediaId);
    const events = await eventsOf();
    // A double press without JavaScript: the version is old, but the entry holds what it says.
    const again = await saveEntryForm(db, userId, mediaId, form, today);

    expect([first, again]).toEqual([
      { outcome: "saved" },
      { outcome: "saved" },
    ]);
    expect(await readOf(userId, mediaId)).toEqual(afterFirst);
    expect(await eventsOf()).toBe(events);
  });

  it("answers saved to a form sent twice whose first save the rules added to", async () => {
    const { userId, mediaId } = await entryOf(opened);
    // Completed with no finish date: the rules write today's.
    const form = formOf(await versionOf(userId, mediaId), {
      status: "completed",
    });

    const first = await saveEntryForm(db, userId, mediaId, form, today);
    const afterFirst = await readOf(userId, mediaId);
    const again = await saveEntryForm(db, userId, mediaId, form, today);

    expect(afterFirst).toMatchObject({ finishedAt: today });
    expect([first, again]).toEqual([
      { outcome: "saved" },
      { outcome: "saved" },
    ]);
    expect(await readOf(userId, mediaId)).toEqual(afterFirst);
  });

  it("does not name the unit of a book that never had one as a change", async () => {
    const ana = await newUser();
    const book = await newMedia({ type: "book", title: "Rayuela" });
    await addEntry(db, ana.id, book.id);
    const drawnWith = await versionOf(ana.id, book.id);
    const stored = await readOf(ana.id, book.id);
    expect(stored.progressUnit).toBeNull();
    // The page of a book always sends its unit, in a hidden field.
    const fields = {
      status: "planned",
      progress: "0",
      progressUnit: "pages",
      progressTotal: "",
      startedAt: "",
      visibility: stored.visibility,
    };
    await setEntry(db, ana.id, book.id, { ...stored, notes: "Del teléfono" });

    const result = await saveEntryForm(
      db,
      ana.id,
      book.id,
      formOf(drawnWith, fields),
      today,
    );

    expect(result).toMatchObject({
      outcome: "stale",
      stale: { differs: ["notes"] },
    });
  });

  it("is stale after a +1 made elsewhere, and does not take the step back", async () => {
    const { userId, mediaId } = await entryOf(opened);
    const drawnWith = await versionOf(userId, mediaId);
    await updateEntry(db, userId, mediaId, step);

    const result = await saveEntryForm(
      db,
      userId,
      mediaId,
      formOf(drawnWith, { notes: "Mientras tanto" }),
      today,
    );

    expect(result).toMatchObject({
      outcome: "stale",
      stale: { differs: ["progress", "notes"] },
    });
    expect(await readOf(userId, mediaId)).toMatchObject({
      progress: 6,
      notes: null,
    });
  });

  it("says missing for an entry that was removed elsewhere, and for somebody else's", async () => {
    const { userId, mediaId } = await entryOf(opened);
    const form = formOf(await versionOf(userId, mediaId));
    const beto = await newUser();

    expect(await saveEntryForm(db, beto.id, mediaId, form, today)).toEqual({
      outcome: "missing",
    });
    await removeEntry(db, userId, mediaId);
    expect(await saveEntryForm(db, userId, mediaId, form, today)).toEqual({
      outcome: "missing",
    });
  });
});

describe("updateEntry", () => {
  it("never brings back an old visibility: a step that read the entry before it became private steps on the private one", async () => {
    const { userId, mediaId } = await entryOf();
    let raced = false;

    const result = await updateEntry(db, userId, mediaId, async (current) => {
      if (!raced) {
        raced = true;
        // The person makes the entry private after the step read it as public.
        await setEntry(db, userId, mediaId, {
          ...watching,
          visibility: "private",
        });
      }
      return step(current);
    });

    expect(result).toMatchObject({ outcome: "saved" });
    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      progress: 6,
      visibility: "private",
    });
  });

  it("gives N+2 when two steps are sent at the same time", async () => {
    const { userId, mediaId } = await entryOf();

    const results = await Promise.all([
      updateEntry(db, userId, mediaId, step),
      updateEntry(db, userId, mediaId, step),
    ]);

    expect(results.map((result) => result.outcome)).toEqual(["saved", "saved"]);
    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      progress: 7,
    });
  });

  it("does not undo the notes written while a status change was being worked out", async () => {
    const { userId, mediaId } = await entryOf();
    let raced = false;

    await updateEntry(db, userId, mediaId, async (current) => {
      if (!raced) {
        raced = true;
        await setEntry(db, userId, mediaId, {
          ...watching,
          notes: "Nota nueva",
        });
      }
      return applyStatus(current, "paused", context(current.type));
    });

    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      status: "paused",
      notes: "Nota nueva",
    });
  });

  it("says conflict after a few lost races, and missing for an entry that is not there", async () => {
    const { userId, mediaId } = await entryOf();

    // Something changes the entry every time the step is worked out.
    const always = await updateEntry(db, userId, mediaId, async (current) => {
      await setEntry(db, userId, mediaId, { ...watching, score: 1 });
      return step(current);
    });
    const beto = await newUser();
    const none = await updateEntry(db, beto.id, mediaId, step);

    expect(always).toEqual({ outcome: "conflict" });
    expect(none).toEqual({ outcome: "missing" });
    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      progress: 5,
    });
  });

  it("lets five steps sent together all land", async () => {
    const { userId, mediaId } = await entryOf();

    await Promise.all(
      [1, 2, 3, 4, 5].map(() => updateEntry(db, userId, mediaId, step)),
    );

    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      progress: 10,
    });
  });
});

describe("the version of an entry", () => {
  it("is different after every write, even two in a row", async () => {
    const { userId, mediaId } = await entryOf();
    const seen = new Set([await versionOf(userId, mediaId)]);

    for (let progress = 6; progress < 16; progress += 1) {
      await setEntry(db, userId, mediaId, { ...watching, progress });
      seen.add(await versionOf(userId, mediaId));
    }

    expect(seen.size).toBe(11);
  });
});

describe("rewatchEntry with the version it read", () => {
  const finished: EntryState = {
    ...watching,
    status: "completed",
    finishedAt: "2026-02-01",
  };
  const restarted: EntryState = {
    ...finished,
    status: "in_progress",
    progress: 0,
    finishedAt: null,
  };

  it("restarts nothing and saves no viewing when the entry changed after the read", async () => {
    const { userId, mediaId } = await entryOf(finished);
    const stale = await readOf(userId, mediaId);
    await setEntry(db, userId, mediaId, { ...finished, notes: "Nueva" });

    expect(await rewatchEntry(db, userId, mediaId, restarted, stale)).toBe(
      "conflict",
    );

    expect(await getEntry(db, userId, mediaId, "es")).toMatchObject({
      status: "completed",
      notes: "Nueva",
    });
    const { rows } = await db.execute(
      sql`SELECT count(*)::int AS viewings FROM library_viewings`,
    );
    expect(rows[0]).toMatchObject({ viewings: 0 });
  });

  it("says missing, not conflict, for an entry that was deleted after the read", async () => {
    const { userId, mediaId } = await entryOf(finished);
    const stale = await readOf(userId, mediaId);
    await removeEntry(db, userId, mediaId);

    expect(await rewatchEntry(db, userId, mediaId, restarted, stale)).toBe(
      "missing",
    );
  });

  it("restarts on the current version, and refuses (not a conflict) an entry that is not completed", async () => {
    const { userId, mediaId } = await entryOf(finished);

    expect(await restartEntry(db, userId, mediaId, restarted)).toBe("saved");
    // Now in progress: the version is the current one, so the refusal is the rules'.
    expect(await restartEntry(db, userId, mediaId, restarted)).toBe("refused");
  });
});
