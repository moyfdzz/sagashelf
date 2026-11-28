import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type { CustomFields } from "../server/custom/schema";
import {
  createCustomEntry,
  deleteCustomEntry,
  getOwnCustomEntry,
  listOwnCustomEntries,
  trackCustomEntry,
  updateCustomEntry,
} from "../server/db/custom-entries";
import {
  decideCustomEntry,
  listPendingCustomEntries,
} from "../server/db/custom-moderation";
import { getEntry, listLibrary } from "../server/db/library";
import {
  auditLog,
  customEntries,
  libraryEntries,
  listItems,
  lists,
  mediaItems,
  mediaParts,
} from "../server/db/schema";
import { libraryQuerySchema } from "../server/library/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-19: a person adds a title no catalog has, tracks it in their library, edits it, deletes it,
// and may suggest it, so a moderator decides whether others may read it.

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE users, media_items, audit_log RESTART IDENTITY CASCADE`,
  );
});

const fields = (overrides: Partial<CustomFields> = {}): CustomFields => ({
  title: "My zine",
  kind: "book",
  year: 2024,
  parts: 40,
  visibility: "private",
  ...overrides,
});

async function created(ownerId: string, overrides: Partial<CustomFields> = {}) {
  const result = await createCustomEntry(db, ownerId, fields(overrides));
  if (result.outcome !== "created") throw new Error("Not created");
  return result.mediaId;
}

const episodesOf = async (mediaId: string) =>
  (
    await db
      .select({ kind: mediaParts.kind, number: mediaParts.number })
      .from(mediaParts)
      .where(eq(mediaParts.mediaId, mediaId))
      .orderBy(asc(mediaParts.kind), asc(mediaParts.number))
  ).map((part) => `${part.kind} ${part.number}`);

const entryOf = async (mediaId: string) => {
  const [row] = await db
    .select({
      progress: libraryEntries.progress,
      progressUnit: libraryEntries.progressUnit,
      progressTotal: libraryEntries.progressTotal,
      status: libraryEntries.status,
    })
    .from(libraryEntries)
    .where(eq(libraryEntries.mediaId, mediaId));
  return row;
};

const customRow = async (mediaId: string) => {
  const [row] = await db
    .select({
      kind: customEntries.kind,
      visibility: customEntries.visibility,
      moderationState: customEntries.moderationState,
      parts: customEntries.parts,
    })
    .from(customEntries)
    .where(eq(customEntries.mediaId, mediaId));
  return row;
};

describe("createCustomEntry", () => {
  it("writes the title, its entry, private and waiting, and puts it in the library as planned", async () => {
    const ana = await newUser();

    const id = await created(ana.id);

    expect(
      await db
        .select({
          type: mediaItems.type,
          title: mediaItems.title,
          year: mediaItems.year,
        })
        .from(mediaItems),
    ).toEqual([{ type: "custom", title: "My zine", year: 2024 }]);
    expect(await customRow(id)).toEqual({
      kind: "book",
      visibility: "private",
      moderationState: "pending",
      parts: 40,
    });
    expect(await entryOf(id)).toEqual({
      progress: 0,
      progressUnit: "pages",
      progressTotal: 40,
      status: "planned",
    });
    expect(await episodesOf(id)).toEqual([]);
  });

  it("writes the episodes of a series as season 1, so the library counts them", async () => {
    const ana = await newUser();

    const id = await created(ana.id, { kind: "series", parts: 3 });

    expect(await episodesOf(id)).toEqual([
      "season 1",
      "episode 1",
      "episode 2",
      "episode 3",
    ]);
    expect(await entryOf(id)).toEqual({
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      status: "planned",
    });
    const entry = await getEntry(db, ana.id, id, "es");
    expect(entry).toMatchObject({ type: "series", custom: true });
  });

  it("counts the chapters of a manga, and nothing for a movie", async () => {
    const ana = await newUser();

    const manga = await created(ana.id, { kind: "manga", parts: 12 });
    const movie = await created(ana.id, {
      kind: "movie",
      parts: null,
      title: "A short film",
    });

    expect(await entryOf(manga)).toMatchObject({
      progressUnit: "chapters",
      progressTotal: 12,
    });
    expect(await entryOf(movie)).toMatchObject({
      progressUnit: null,
      progressTotal: null,
    });
    expect(await episodesOf(movie)).toEqual([]);
  });

  it("refuses a title past the limit of 100 a person", async () => {
    const ana = await newUser();
    const ben = await newUser();
    for (let i = 0; i < 100; i += 1) {
      await created(ana.id, { title: `Title ${i}` });
    }

    expect(await createCustomEntry(db, ana.id, fields())).toEqual({
      outcome: "limit",
    });
    expect((await createCustomEntry(db, ben.id, fields())).outcome).toBe(
      "created",
    );
    expect(await db.$count(customEntries)).toBe(101);
    expect(await db.$count(mediaItems)).toBe(101);
  });
});

describe("the library of the owner", () => {
  it("files a custom title under the kind its owner chose", async () => {
    const ana = await newUser();
    await created(ana.id, { kind: "book" });

    const library = await listLibrary(
      db,
      ana.id,
      libraryQuerySchema.parse({ type: "book" }),
      "es",
    );

    expect(library.counts).toMatchObject({ all: 1, book: 1, movie: 0 });
    const rows = library.sections.flatMap((section) => section.rows);
    expect(rows.map((row) => [row.title, row.type])).toEqual([
      ["My zine", "book"],
    ]);
  });
});

describe("updateCustomEntry", () => {
  it("saves the fields of the owner's title, and nobody else's", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const id = await created(ana.id);

    expect(
      await updateCustomEntry(db, ben.id, id, fields({ title: "Taken" })),
    ).toBe("missing");
    expect(
      await updateCustomEntry(
        db,
        ana.id,
        id,
        fields({ title: "My zine, 2nd ed.", year: 2025 }),
      ),
    ).toBe("saved");

    const [title] = await db
      .select({ title: mediaItems.title, year: mediaItems.year })
      .from(mediaItems);
    expect(title).toEqual({ title: "My zine, 2nd ed.", year: 2025 });
  });

  it("keeps the decision of an approved title saved unchanged, and asks again after a change", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { visibility: "public" });
    await db
      .update(customEntries)
      .set({ moderationState: "approved" })
      .where(eq(customEntries.mediaId, id));

    await updateCustomEntry(db, ana.id, id, fields({ visibility: "public" }));
    expect((await customRow(id))?.moderationState).toBe("approved");

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ visibility: "public", title: "Something else" }),
    );
    expect(await customRow(id)).toMatchObject({
      visibility: "public",
      moderationState: "pending",
    });
  });

  it("asks again when the kind changes, or when a rejected title is suggested again", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { visibility: "public" });
    await db
      .update(customEntries)
      .set({ moderationState: "approved" })
      .where(eq(customEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ visibility: "public", kind: "manga" }),
    );
    expect((await customRow(id))?.moderationState).toBe("pending");

    await db
      .update(customEntries)
      .set({ moderationState: "rejected", visibility: "private" })
      .where(eq(customEntries.mediaId, id));
    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ visibility: "public", kind: "manga" }),
    );
    expect(await customRow(id)).toMatchObject({
      visibility: "public",
      moderationState: "pending",
    });
  });

  it("drops the episodes past a lower end and brings the progress down to it", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "anime", parts: 5 });
    await db
      .update(libraryEntries)
      .set({ progress: 4, status: "in_progress" })
      .where(eq(libraryEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "anime", parts: 2 }),
    );

    expect(await episodesOf(id)).toEqual([
      "season 1",
      "episode 1",
      "episode 2",
    ]);
    expect(await entryOf(id)).toMatchObject({ progress: 2 });

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "anime", parts: 4 }),
    );
    expect(await episodesOf(id)).toEqual([
      "season 1",
      "episode 1",
      "episode 2",
      "episode 3",
      "episode 4",
    ]);
  });

  it("moves the parts from episodes to pages when a series becomes a book", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "series", parts: 3 });

    await updateCustomEntry(db, ana.id, id, fields({ kind: "book", parts: 2 }));

    expect(await episodesOf(id)).toEqual([]);
    expect(await entryOf(id)).toMatchObject({
      progressUnit: "pages",
      progressTotal: 2,
    });
    expect(await getOwnCustomEntry(db, ana.id, id)).toMatchObject({
      kind: "book",
      parts: 2,
    });
  });

  it("leaves the volumes of a manga its reader counts by volume, since the form counts chapters", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "manga", parts: 120 });
    await db
      .update(libraryEntries)
      .set({ progressUnit: "volumes", progressTotal: 12, progress: 11 })
      .where(eq(libraryEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "manga", parts: 10 }),
    );

    expect(await entryOf(id)).toMatchObject({
      progressUnit: "volumes",
      progressTotal: 12,
      // 11 volumes, more than the 10 chapters the form now says: not capped by them.
      progress: 11,
    });
    expect((await getOwnCustomEntry(db, ana.id, id))?.parts).toBe(10);
  });

  it("keeps a completed title complete at a new end", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "series", parts: 12 });
    await db
      .update(libraryEntries)
      .set({ progress: 12, status: "completed" })
      .where(eq(libraryEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "series", parts: 24 }),
    );

    expect(await entryOf(id)).toMatchObject({
      progress: 24,
      status: "completed",
    });
  });

  it("starts the progress again when the kind now counts something else", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "book", parts: 300 });
    await db
      .update(libraryEntries)
      .set({ progress: 250, status: "in_progress" })
      .where(eq(libraryEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "series", parts: null }),
    );

    expect(await entryOf(id)).toMatchObject({
      progress: 0,
      progressUnit: null,
      progressTotal: null,
    });
  });

  it("keeps the state and the version of a title saved with no change a moderator reads", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { title: "No" });
    await db
      .update(customEntries)
      .set({ moderationState: "rejected" })
      .where(eq(customEntries.mediaId, id));
    const versionOf = async () =>
      String(
        (
          await db.execute(
            sql`SELECT (updated_at AT TIME ZONE 'UTC')::text AS v FROM custom_entries`,
          )
        ).rows[0]?.v,
      );
    const before = await versionOf();

    // Only the parts change: nothing a moderator reads.
    await updateCustomEntry(db, ana.id, id, fields({ title: "No", parts: 41 }));

    expect((await customRow(id))?.moderationState).toBe("rejected");
    expect(await versionOf()).toBe(before);
    expect((await listOwnCustomEntries(db, ana.id))[0]?.state).toBe("rejected");
  });
});

describe("a custom title taken out of the library", () => {
  it("keeps its parts, and goes back to the library with them", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const id = await created(ana.id, { kind: "book", parts: 40 });
    await db.delete(libraryEntries).where(eq(libraryEntries.mediaId, id));

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ kind: "book", parts: 350 }),
    );
    expect(await getOwnCustomEntry(db, ana.id, id)).toMatchObject({
      parts: 350,
      inLibrary: false,
    });

    expect(await trackCustomEntry(db, ben.id, id)).toBe(false);
    expect(await db.$count(libraryEntries)).toBe(0);
    expect(await trackCustomEntry(db, ana.id, id)).toBe(true);
    expect(await entryOf(id)).toEqual({
      progress: 0,
      progressUnit: "pages",
      progressTotal: 350,
      status: "planned",
    });
    // Already there: nothing changes.
    expect(await trackCustomEntry(db, ana.id, id)).toBe(true);
    expect(await db.$count(libraryEntries)).toBe(1);
  });

  it("goes back with no total when it counts episodes, which are its parts", async () => {
    const ana = await newUser();
    const id = await created(ana.id, { kind: "anime", parts: 3 });
    await db.delete(libraryEntries).where(eq(libraryEntries.mediaId, id));

    await trackCustomEntry(db, ana.id, id);

    expect(await entryOf(id)).toMatchObject({
      progressUnit: null,
      progressTotal: null,
    });
    const entry = await getEntry(db, ana.id, id, "es");
    expect(entry).toMatchObject({ type: "anime", custom: true });
  });
});

describe("deleteCustomEntry and the owner's list of titles", () => {
  it("deletes the owner's title with its entry and its place in lists, and nobody else's", async () => {
    const ana = await newUser();
    const ben = await newUser();
    const id = await created(ana.id);
    const [list] = await db
      .insert(lists)
      .values({ ownerId: ana.id, title: "Mine" })
      .returning();
    if (!list) throw new Error("No list");
    await db
      .insert(listItems)
      .values({ listId: list.id, mediaId: id, position: 0 });

    expect(await listOwnCustomEntries(db, ana.id)).toMatchObject([
      {
        mediaId: id,
        title: "My zine",
        state: "private",
        inLibrary: true,
        lists: 1,
      },
    ]);
    expect(await listOwnCustomEntries(db, ben.id)).toEqual([]);
    expect(await getOwnCustomEntry(db, ben.id, id)).toBeNull();

    expect(await deleteCustomEntry(db, ben.id, id)).toBe(false);
    expect(await deleteCustomEntry(db, ana.id, id)).toBe(true);

    expect(await db.$count(mediaItems)).toBe(0);
    expect(await db.$count(customEntries)).toBe(0);
    expect(await db.$count(libraryEntries)).toBe(0);
    expect(await db.$count(listItems)).toBe(0);
  });

  it("says a rejected title was rejected, and a suggested one is under review", async () => {
    const ana = await newUser();
    const rejected = await created(ana.id, { title: "No" });
    await created(ana.id, {
      title: "Wait",
      visibility: "public",
    });
    await db
      .update(customEntries)
      .set({ moderationState: "rejected" })
      .where(eq(customEntries.mediaId, rejected));

    const rows = await listOwnCustomEntries(db, ana.id);

    expect(rows.map((row) => [row.title, row.state])).toEqual([
      ["Wait", "pending"],
      ["No", "rejected"],
    ]);
  });
});

describe("the moderation of a suggested title", () => {
  it("lists only the suggested titles that wait, oldest first", async () => {
    const ana = await newUser();
    await created(ana.id, { title: "Private" });
    const first = await created(ana.id, {
      title: "First",
      visibility: "public",
    });
    await created(ana.id, { title: "Second", visibility: "public" });

    const queue = await listPendingCustomEntries(db, 10, 0);

    expect(queue.map((row) => [row.title, row.username])).toEqual([
      ["First", ana.username],
      ["Second", ana.username],
    ]);
    expect(queue[0]?.mediaId).toBe(first);
  });

  it("approves the text the moderator read, and writes the audit log in the same statement", async () => {
    const ana = await newUser();
    const admin = await newUser({ role: "admin" });
    const id = await created(ana.id, { visibility: "public" });
    const [read] = await listPendingCustomEntries(db, 10, 0);
    if (!read) throw new Error("Not queued");

    expect(
      await decideCustomEntry(db, admin.id, id, read.version, "approve"),
    ).toBe(true);
    expect(await customRow(id)).toMatchObject({
      visibility: "public",
      moderationState: "approved",
    });
    expect(
      await db
        .select({
          actorId: auditLog.actorId,
          action: auditLog.action,
          targetType: auditLog.targetType,
          metadata: auditLog.metadata,
        })
        .from(auditLog),
    ).toEqual([
      {
        actorId: admin.id,
        action: "custom_entry.approved",
        targetType: "custom_entry",
        metadata: { kind: "book" },
      },
    ]);
    // Decided already: a second press changes nothing and logs nothing.
    expect(
      await decideCustomEntry(db, admin.id, id, read.version, "approve"),
    ).toBe(false);
    expect(await db.$count(auditLog)).toBe(1);
  });

  it("decides only a title that still waits, even with the version it has now", async () => {
    const ana = await newUser();
    const admin = await newUser({ role: "admin" });
    const id = await created(ana.id, { visibility: "public" });
    await db
      .update(customEntries)
      .set({ moderationState: "approved" })
      .where(eq(customEntries.mediaId, id));
    const { rows } = await db.execute(
      sql`SELECT (updated_at AT TIME ZONE 'UTC')::text AS version FROM custom_entries`,
    );
    const current = String(rows[0]?.version);

    expect(await decideCustomEntry(db, admin.id, id, current, "reject")).toBe(
      false,
    );
    expect(await customRow(id)).toMatchObject({
      visibility: "public",
      moderationState: "approved",
    });
    expect(await db.$count(auditLog)).toBe(0);
  });

  it("refuses a decision on a text its owner changed after the moderator read it", async () => {
    const ana = await newUser();
    const admin = await newUser({ role: "admin" });
    const id = await created(ana.id, { visibility: "public" });
    const [read] = await listPendingCustomEntries(db, 10, 0);
    if (!read) throw new Error("Not queued");

    await updateCustomEntry(
      db,
      ana.id,
      id,
      fields({ visibility: "public", title: "Something worse" }),
    );

    expect(
      await decideCustomEntry(db, admin.id, id, read.version, "approve"),
    ).toBe(false);
    expect((await customRow(id))?.moderationState).toBe("pending");
    expect(await db.$count(auditLog)).toBe(0);
  });

  it("makes a rejected title private again, and leaves it in its owner's library", async () => {
    const ana = await newUser();
    const admin = await newUser({ role: "admin" });
    const id = await created(ana.id, { visibility: "public" });
    const [read] = await listPendingCustomEntries(db, 10, 0);
    if (!read) throw new Error("Not queued");

    expect(
      await decideCustomEntry(db, admin.id, id, read.version, "reject"),
    ).toBe(true);

    expect(await customRow(id)).toMatchObject({
      visibility: "private",
      moderationState: "rejected",
    });
    expect(await entryOf(id)).toBeDefined();
    expect(await listPendingCustomEntries(db, 10, 0)).toEqual([]);
    const [log] = await db.select({ action: auditLog.action }).from(auditLog);
    expect(log?.action).toBe("custom_entry.rejected");
  });
});
