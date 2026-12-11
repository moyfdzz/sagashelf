import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount, type AccountExport } from "../server/account/export";
import { isReservedUsername } from "../server/auth/clerk-user";
import { eraseAccount, erasedColumns } from "../server/db/erase-user";
import {
  activity,
  blocks,
  contactMessages,
  customEntries,
  followRequests,
  follows,
  libraryEntries,
  libraryViewings,
  likes,
  reviews,
  listItems,
  lists,
  mediaItems,
  mutes,
  notifications,
  sagaSuggestions,
  sagas,
  users,
  webhookEndpoints,
} from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/**
 * The columns that point at a person and stay when the account is erased, with the reason. The
 * row of an erased account stays too, without anything that says who it was (ADR-014).
 */
const keptColumns: Readonly<Record<string, string>> = {
  "reports.reporter_id":
    "a report outlives the person who made it, so a moderator can still act on it",
  "reports.resolved_by": "records which moderator closed a report",
  "audit_log.actor_id": "the audit log must not lose who did what",
  "picture_uploads.user_id":
    "deleting an account must not erase the trace of what it tried to publish; deleted after 90 days, or a year after a confirmed case of minors (ADR-086)",
  "contact_messages.handled_by":
    "records which administrator handled a message, and is emptied when that account goes",
};

/** Where the export shows each erased column. Each one must hold rows for a full account. */
const exportedColumns: Readonly<
  Record<string, (data: AccountExport) => readonly unknown[]>
> = {
  "library_entries.user_id": (data) => data.libraryEntries,
  "custom_entries.owner_id": (data) => data.customEntries,
  "lists.owner_id": (data) => data.lists,
  "webhook_endpoints.user_id": (data) => data.webhooks,
  "notifications.user_id": (data) => data.notifications,
  "follows.follower_id": (data) => data.social.following,
  "blocks.blocker_id": (data) => data.social.blocked,
  "mutes.muter_id": (data) => data.social.muted,
  "follow_requests.requester_id": (data) => data.social.requestsSent,
  "follow_requests.target_id": (data) => data.social.requestsReceived,
  "contact_messages.user_id": (data) => data.contactMessages,
  "activity.actor_id": (data) => data.activity,
  "likes.user_id": (data) => data.likes,
  "reviews.user_id": (data) => data.reviews,
  "saga_suggestions.author_id": (data) => data.sagaSuggestions,
};

/** The erased columns that the export leaves out, with the reason. */
const notExportedColumns: Readonly<Record<string, string>> = {
  "follows.followee_id": "who follows the person is what someone else did",
  "blocks.blocked_id": "who blocked the person is what someone else did",
  "mutes.muted_id": "who muted the person is what someone else did",
  "import_jobs.user_id":
    "a copy of the titles of a file the person uploaded and still has, kept 30 days (SAG-241)",
};

const erasedNames = erasedColumns.map(
  ([table, column]) => `${table}.${column}`,
);

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE users, media_items, outbox, processed_webhooks RESTART IDENTITY CASCADE`,
  );
});

/** A person with something in every table that holds what a person makes or follows. */
async function personWithEverything() {
  const ana = await newUser({
    clerkId: "user_ana",
    username: "ana_reads",
    emailCanonical: "ana@example.test",
    displayName: "Ana",
    avatarUrl: "https://img.clerk.com/ana",
    bio: "private thoughts",
    adultContentAt: new Date("2026-10-01T00:00:00Z"),
    timeZone: "America/Mexico_City",
  });
  const bob = await newUser({ clerkId: "user_bob", username: "bob_reads" });
  const movie = await newMedia({ title: "A shared movie" });
  const mine = await newMedia({
    title: "Ana's secret custom title",
    type: "custom",
    originalTitle: "El título secreto de Ana",
    year: 1999,
    creators: ["Ana Author"],
    runtimeMinutes: 90,
    genres: ["drama"],
    imageUrl: "https://example.test/cover.png",
    status: "finished",
  });

  const [entry] = await db
    .insert(libraryEntries)
    .values({
      userId: ana.id,
      mediaId: movie.id,
      status: "completed",
      notes: "a private note",
    })
    .returning();
  if (!entry) throw new Error("The entry was not created");
  await db.insert(libraryViewings).values({
    entryId: entry.id,
    finishedOn: "2025-05-03",
    notes: "an old viewing",
  });
  await db.insert(customEntries).values({
    mediaId: mine.id,
    ownerId: ana.id,
    kind: "book",
    visibility: "public",
  });
  await db
    .insert(contactMessages)
    .values({ userId: ana.id, kind: "help", body: "a question of Ana" });
  const [list] = await db
    .insert(lists)
    .values({ ownerId: ana.id, title: "Best of", visibility: "public" })
    .returning();
  if (!list) throw new Error("The list was not created");
  await db
    .insert(listItems)
    .values({ listId: list.id, mediaId: movie.id, note: "ana's note" });
  await db.insert(follows).values([
    { followerId: ana.id, followeeId: bob.id },
    { followerId: bob.id, followeeId: ana.id },
  ]);
  await db.insert(blocks).values({ blockerId: ana.id, blockedId: bob.id });
  // Who each one muted (SAG-21): both directions are erased with the account.
  await db.insert(mutes).values([
    { muterId: ana.id, mutedId: bob.id },
    { muterId: bob.id, mutedId: ana.id },
  ]);
  // Requests to follow (SAG-108): both directions are erased with the account.
  await db.insert(followRequests).values([
    { requesterId: ana.id, targetId: bob.id },
    { requesterId: bob.id, targetId: ana.id },
  ]);
  const [post] = await db
    .insert(activity)
    .values({ actorId: ana.id, type: "completed", mediaId: movie.id })
    .returning();
  if (!post) throw new Error("The post was not created");
  // A like of each one on the event of the other (SAG-22): both are erased with the account.
  const [bobsPost] = await db
    .insert(activity)
    .values({ actorId: bob.id, type: "rated", mediaId: movie.id })
    .returning();
  if (!bobsPost) throw new Error("The post was not created");
  // A review with its event and a like of Bob on it (ADR-053, ADR-056): all go with the account.
  const [reviewed] = await db
    .insert(activity)
    .values({ actorId: ana.id, type: "reviewed", mediaId: movie.id })
    .returning();
  if (!reviewed) throw new Error("The review event was not created");
  await db.insert(reviews).values({
    userId: ana.id,
    mediaId: movie.id,
    body: "An honest review of the movie. ".repeat(20),
    fingerprint: "a".repeat(64),
    visibility: "public",
    activityId: reviewed.id,
  });
  await db.insert(likes).values([
    { userId: bob.id, activityId: post.id },
    { userId: ana.id, activityId: bobsPost.id },
    { userId: bob.id, activityId: reviewed.id },
  ]);
  // What the inbox told them (SAG-102): one read and one unread, and one of the other person.
  await db.insert(notifications).values([
    {
      userId: ana.id,
      type: "episode.aired",
      payload: { title: "Ana's private watching", mediaId: movie.id },
      dedupeKey: "episode:ana:1",
    },
    {
      userId: ana.id,
      type: "episode.aired",
      payload: { title: "Another one" },
      dedupeKey: "episode:ana:2",
      readAt: new Date("2026-11-03T12:00:00Z"),
    },
    {
      userId: bob.id,
      type: "episode.aired",
      payload: { title: "Bob's one" },
      dedupeKey: "episode:bob:1",
    },
  ]);
  // A work they said a saga is missing (SAG-93). The saga is not theirs and stays.
  const [saga] = await db
    .insert(sagas)
    .values({ slug: `erasure-${crypto.randomUUID()}`, title: "A saga" })
    .returning();
  if (!saga) throw new Error("The saga was not created");
  await db.insert(sagaSuggestions).values({
    sagaId: saga.id,
    authorId: ana.id,
    work: "A missing sequel",
    note: "It continues the story",
  });
  await db.insert(webhookEndpoints).values({
    userId: ana.id,
    kind: "discord",
    url: "https://discord.com/api/webhooks/1/not-a-real-token",
    eventTypes: ["library.completed"],
  });
  return { ana, bob, movie };
}

describe("eraseAccount", () => {
  it("erases what the person made and follows, and keeps what is not theirs", async () => {
    const { ana, bob, movie } = await personWithEverything();

    expect(await eraseAccount(db, "user_ana")).toBe(true);

    for (const table of [
      libraryEntries,
      libraryViewings,
      customEntries,
      lists,
      listItems,
      follows,
      blocks,
      mutes,
      followRequests,
      likes,
      reviews,
      sagaSuggestions,
    ]) {
      expect(await db.select().from(table), String(table)).toHaveLength(0);
    }
    // Their events are gone and the other person's stays.
    const events = await db.select().from(activity);
    expect(events.map((row) => row.actorId)).toEqual([bob.id]);
    // Their notifications are gone and the other person's stays.
    const left = await db.select().from(notifications);
    expect(left.map((row) => row.userId)).toEqual([bob.id]);
    // The shared title stays; the title the person wrote is gone with their entry.
    const titles = (await db.select().from(mediaItems)).map((m) => m.title);
    expect(titles).toEqual([movie.title]);
    // The other person keeps their account.
    const [other] = await db.select().from(users).where(eq(users.id, bob.id));
    expect(other?.username).toBe("bob_reads");
    expect(ana.id).not.toBe(bob.id);
  });

  it("leaves no name, no email, no bio and no photo, and frees the username and the email", async () => {
    await personWithEverything();
    await eraseAccount(db, "user_ana");

    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.clerkId, "user_ana"));
    expect(row).toMatchObject({
      displayName: null,
      avatarUrl: null,
      bio: null,
      privacy: "private",
      adultContentAt: null,
      timeZone: null,
    });
    expect(row?.deletedAt).toBeInstanceOf(Date);
    expect(row?.username).toMatch(/^deleted-[0-9a-f]{12}$/);
    // Nobody can sign up with the name an erasure gives (SAG-231).
    expect(isReservedUsername(row?.username ?? "")).toBe(true);
    expect(row?.emailCanonical).toBe(`deleted:${row?.id}`);

    // The username and the email can be used by a new account.
    const again = await newUser({
      clerkId: "user_ana_again",
      username: "ana_reads",
      emailCanonical: "ana@example.test",
    });
    expect(again.username).toBe("ana_reads");
  });

  it("erases two accounts made in the same millisecond (their ids share the time part)", async () => {
    // A UUID v7 starts with the time in milliseconds, so the erased username must not come from
    // the start of the id: the second erasure failed on the unique username (SAG-271's CI).
    await newUser({
      id: "01a20146-c121-7000-8000-00000000000a",
      clerkId: "user_same_1",
      username: "same_one",
      emailCanonical: "same1@example.test",
    });
    await newUser({
      id: "01a20146-c121-7000-8000-00000000000b",
      clerkId: "user_same_2",
      username: "same_two",
      emailCanonical: "same2@example.test",
    });

    expect(await eraseAccount(db, "user_same_1")).toBe(true);
    expect(await eraseAccount(db, "user_same_2")).toBe(true);
  });

  it("does nothing the second time and for an unknown account", async () => {
    await personWithEverything();

    expect(await eraseAccount(db, "user_ana")).toBe(true);
    expect(await eraseAccount(db, "user_ana")).toBe(false);
    expect(await eraseAccount(db, "user_nobody")).toBe(false);
  });

  it("is atomic: the account stays whole if a statement fails", async () => {
    const { ana } = await personWithEverything();
    // A trigger that refuses to delete a follow makes the statement fail.
    await db.execute(sql`
      CREATE FUNCTION refuse_follow_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'refused'; END $$ LANGUAGE plpgsql
    `);
    await db.execute(sql`
      CREATE TRIGGER refuse_follow_delete BEFORE DELETE ON follows
      FOR EACH ROW EXECUTE FUNCTION refuse_follow_delete()
    `);
    try {
      await expect(eraseAccount(db, "user_ana")).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_follow_delete ON follows`);
      await db.execute(sql`DROP FUNCTION refuse_follow_delete()`);
    }

    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row).toMatchObject({ displayName: "Ana", bio: "private thoughts" });
    expect(row?.deletedAt).toBeNull();
    expect(await db.select().from(libraryEntries)).toHaveLength(1);
  });

  it("erases or explains every column that points at a person (a new one cannot be forgotten)", async () => {
    const { rows } = await db.execute(sql`
      SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f'
        AND c.confrelid = 'users'::regclass
    `);
    const inDatabase = rows.map((r) => `${r.tbl}.${r.col}`).sort();
    const handled = [...erasedNames, ...Object.keys(keptColumns)].sort();

    expect(handled).toEqual(inDatabase);
  });
});

describe("exportAccount", () => {
  it("says where each erased column is exported, or why it is not", () => {
    const classified = [
      ...Object.keys(exportedColumns),
      ...Object.keys(notExportedColumns),
    ].sort();

    expect(classified).toEqual([...erasedNames].sort());
  });

  it("really has rows for each column it says it exports", async () => {
    const { ana } = await personWithEverything();

    const data = await exportAccount(db, ana.id);
    if (!data) throw new Error("The export is empty");

    for (const [column, read] of Object.entries(exportedColumns)) {
      expect(read(data).length, column).toBeGreaterThan(0);
    }
  });

  it("gives the person their own data and nobody else's", async () => {
    const { ana } = await personWithEverything();

    const data = await exportAccount(
      db,
      ana.id,
      new Date("2026-10-24T00:00:00Z"),
    );

    expect(data?.profile).toMatchObject({
      username: "ana_reads",
      displayName: "Ana",
      bio: "private thoughts",
      timeZone: "America/Mexico_City",
      adultContentSince: "2026-10-01T00:00:00.000Z",
    });
    expect(data?.libraryEntries).toMatchObject([
      { title: "A shared movie", status: "completed", notes: "a private note" },
    ]);
    expect(data?.customEntries).toMatchObject([
      {
        type: "custom",
        title: "Ana's secret custom title",
        originalTitle: "El título secreto de Ana",
        year: 1999,
        creators: ["Ana Author"],
        runtimeMinutes: 90,
        genres: ["drama"],
        imageUrl: "https://example.test/cover.png",
        status: "finished",
        kind: "book",
        visibility: "public",
      },
    ]);
    expect(data?.lists).toMatchObject([
      {
        title: "Best of",
        visibility: "public",
        items: [{ title: "A shared movie", note: "ana's note" }],
      },
    ]);
    // Never the id of a row, in a custom title or in a list (SAG-171).
    for (const row of [
      ...(data?.customEntries ?? []),
      ...(data?.lists ?? []),
    ]) {
      expect(Object.keys(row)).not.toContain("id");
      expect(Object.keys(row)).not.toContain("mediaId");
      expect(Object.keys(row)).not.toContain("ownerId");
    }
    // The notifications: both of hers, with what each said and when it was read, and not Bob's.
    expect(data?.notifications).toHaveLength(2);
    expect(data?.notifications).toContainEqual({
      type: "episode.aired",
      payload: { title: "Another one" },
      createdAt: expect.any(String),
      readAt: "2026-11-03T12:00:00.000Z",
    });
    expect(JSON.stringify(data?.notifications)).not.toContain("Bob's one");
    // Whom she follows, blocked and muted, by username; never who follows her, and never the mute
    // that Bob made of her.
    expect(data?.social).toEqual({
      following: [{ username: "bob_reads", since: expect.any(String) }],
      blocked: [{ username: "bob_reads", since: expect.any(String) }],
      muted: [{ username: "bob_reads", since: expect.any(String) }],
      requestsSent: [{ username: "bob_reads", since: expect.any(String) }],
      requestsReceived: [{ username: "bob_reads", since: expect.any(String) }],
    });
    // No Clerk id, no role, no email, no id of the account, nothing of other people.
    const text = JSON.stringify(data);
    for (const secret of ["user_ana", "ana@example.test", ana.id]) {
      expect(text).not.toContain(secret);
    }
    // Bob's username is only in the lists of what she did to him, and nowhere else.
    const { social, ...rest } = data ?? { social: null };
    expect(JSON.stringify(rest)).not.toContain("bob_reads");
    expect(JSON.stringify(social)).toContain("bob_reads");
  });

  it("gives nothing for an erased account", async () => {
    const { ana } = await personWithEverything();
    await eraseAccount(db, "user_ana");

    expect(await exportAccount(db, ana.id)).toBeNull();
  });
});
