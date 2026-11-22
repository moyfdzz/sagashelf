import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { eraseAccount } from "../server/db/erase-user";
import { setLike } from "../server/db/feed";
import { findHeaderFacts } from "../server/db/header-facts";
import {
  countUnread,
  listNotifications,
  markAllRead,
} from "../server/db/notifications";
import { notifications, users } from "../server/db/schema";
import type { Level } from "../server/social/can-view";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/**
 * The notices about likes (SAG-271, ADR-061): one per event, who moves it, who is counted, who is
 * named, and when it hides. The expected rows are written by hand, never asked of the code under
 * test.
 */

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

type Person = { id: string; clerkId: string; username: string };

const person = async (
  username: string,
  privacy: Level = "public",
): Promise<Person> => {
  const row = await newUser({
    username,
    privacy,
    clerkId: `user_${username}`,
    emailCanonical: `${username}@example.test`,
  });
  return { id: row.id, clerkId: row.clerkId, username: row.username };
};

const follow = async (follower: Person, followee: Person) => {
  await db.execute(
    sql`INSERT INTO follows (follower_id, followee_id) VALUES (${follower.id}::uuid, ${followee.id}::uuid)`,
  );
};

/** A public event of `actor` on a new title, with its entry (the feed reads an event through it). */
const eventOf = async (
  actor: Person,
  options: { type?: string; mediaType?: "anime" | "custom" } = {},
): Promise<{ id: string; mediaId: string }> => {
  const media = await newMedia({
    type: options.mediaType ?? "anime",
    title: "Frieren",
  });
  // Written by hand: addEntry refuses a custom title.
  await db.execute(sql`
    INSERT INTO library_entries (user_id, media_id, status, visibility)
    VALUES (${actor.id}::uuid, ${media.id}::uuid, 'completed', 'public')`);
  const { rows } = await db.execute(sql`
    INSERT INTO activity (actor_id, type, media_id, payload, visibility)
    VALUES (${actor.id}::uuid, ${options.type ?? "completed"}::activity_type, ${media.id}::uuid,
            '{}'::jsonb, 'public')
    RETURNING id`);
  return { id: String(rows[0]?.id), mediaId: media.id };
};

/** Three people: the author of an event and two followers who may like it. */
const scene = async () => {
  const owner = await person("owner");
  const bea = await person("bea");
  const cris = await person("cris");
  await follow(bea, owner);
  await follow(cris, owner);
  const event = await eventOf(owner);
  return { owner, bea, cris, event };
};

/** What the inbox, the count and the header say to one person, about likes. */
const inbox = async (user: Person) => ({
  items: (await listNotifications(db, user.id, "es")).map((row) =>
    row.like
      ? `${row.type}:${row.like.eventType}:${row.like.count}:${row.like.username}`
      : row.type,
  ),
  unread: await countUnread(db, user.id),
  header: (await findHeaderFacts(db, user.clerkId))?.unread,
});

const rows = async () => db.select().from(notifications);

const pickOne = async () => {
  const [row, ...rest] = await rows();
  if (!row || rest.length > 0) throw new Error("expected exactly one row");
  return row;
};

describe("a like tells the author of the event (SAG-271)", () => {
  it("writes one notice for the author, with the event and the liker's id, and the inbox names the liker", async () => {
    const { owner, bea, event } = await scene();

    expect(await setLike(db, bea.id, event.id, true)).toEqual({ likes: 1 });

    const row = await pickOne();
    expect(row.userId).toBe(owner.id);
    expect(row.type).toBe("like.received");
    expect(row.dedupeKey).toBe(`like:${event.id}`);
    expect(row.payload).toEqual({ activityId: event.id, likerIds: [bea.id] });
    expect(await inbox(owner)).toEqual({
      items: ["like.received:completed:1:bea"],
      unread: 1,
      header: 1,
    });
    // The person who liked is told nothing.
    expect(await inbox(bea)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("groups the likes of one event in one row, naming the newest liker", async () => {
    const { owner, bea, cris, event } = await scene();

    await setLike(db, bea.id, event.id, true);
    await setLike(db, cris.id, event.id, true);

    expect((await pickOne()).payload).toEqual({
      activityId: event.id,
      likerIds: [bea.id, cris.id],
    });
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:2:cris",
    ]);
  });

  it("keeps one row per event: a like on another event is another notice", async () => {
    const { owner, bea, event } = await scene();
    const other = await eventOf(owner, { type: "rated" });

    await setLike(db, bea.id, event.id, true);
    await setLike(db, bea.id, other.id, true);

    expect((await rows()).map((row) => row.dedupeKey).sort()).toEqual(
      [`like:${event.id}`, `like:${other.id}`].sort(),
    );
  });

  it("tells once per person: taking a like back and giving it again neither moves the notice nor marks it unread", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await markAllRead(db, owner.id);
    const before = await pickOne();

    await setLike(db, bea.id, event.id, false);
    await setLike(db, bea.id, event.id, true);

    const after = await pickOne();
    expect(after.readAt).toEqual(before.readAt);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(after.payload).toEqual({ activityId: event.id, likerIds: [bea.id] });
    expect(await inbox(owner)).toEqual({
      items: ["like.received:completed:1:bea"],
      unread: 0,
      header: 0,
    });
  });

  it("moves the notice up and marks it unread when a new person likes", async () => {
    const { owner, bea, cris, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await markAllRead(db, owner.id);
    // An old notice, so moving it up is seen.
    await db.execute(
      sql`UPDATE notifications SET created_at = '2026-01-01T00:00:00Z'`,
    );

    await setLike(db, cris.id, event.id, true);

    const row = await pickOne();
    expect(row.readAt).toBeNull();
    expect(row.createdAt.getTime()).toBeGreaterThan(
      new Date("2026-11-01T00:00:00Z").getTime(),
    );
    expect((await inbox(owner)).unread).toBe(1);
  });

  it("writes nothing for a like that was already there, even after its notice was cleaned up", async () => {
    const { bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    // The hourly job deletes notifications older than 30 days; the like stays.
    await db.delete(notifications);

    await setLike(db, bea.id, event.id, true);

    expect(await rows()).toEqual([]);
  });

  it("writes nothing when the author muted the liker, and the like still counts on the event", async () => {
    const { owner, bea, event } = await scene();
    await db.execute(
      sql`INSERT INTO mutes (muter_id, muted_id) VALUES (${owner.id}::uuid, ${bea.id}::uuid)`,
    );

    expect(await setLike(db, bea.id, event.id, true)).toEqual({ likes: 1 });

    expect(await rows()).toEqual([]);
  });

  it("writes nothing for a like that is refused (the author's own event)", async () => {
    const { owner, event } = await scene();

    expect(await setLike(db, owner.id, event.id, true)).toBeNull();

    expect(await rows()).toEqual([]);
  });
});

describe("what the inbox reads from a like notice (SAG-271)", () => {
  it("counts a Total privacy liker without naming them, and names the newest person who may be named", async () => {
    const { owner, bea, event } = await scene();
    const hidden = await person("hidden");
    await follow(hidden, owner);

    await setLike(db, hidden.id, event.id, true);
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:hidden",
    ]);
    await db.execute(
      sql`UPDATE users SET privacy = 'private' WHERE id = ${hidden.id}::uuid`,
    );
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:null",
    ]);

    await setLike(db, bea.id, event.id, true);
    // Hidden liked first, then Bea: Bea is named and both count.
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:2:bea",
    ]);
    await db.execute(
      sql`UPDATE likes SET created_at = now() + interval '1 hour' WHERE user_id = ${hidden.id}::uuid`,
    );
    // Even when the hidden like is the newest.
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:2:bea",
    ]);
  });

  it("drops a like taken back from the count, and hides the notice when no like is left", async () => {
    const { owner, bea, cris, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await setLike(db, cris.id, event.id, true);

    await setLike(db, cris.id, event.id, false);
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:bea",
    ]);

    await setLike(db, bea.id, event.id, false);
    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
    // Hidden, so "mark all as read" leaves it alone.
    expect(await markAllRead(db, owner.id)).toBe(0);
    expect((await pickOne()).readAt).toBeNull();
  });

  it("leaves out a liker the author muted or blocked, or who blocked the author, and brings them back after", async () => {
    const { owner, bea, cris, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await setLike(db, cris.id, event.id, true);

    await db.execute(
      sql`INSERT INTO mutes (muter_id, muted_id) VALUES (${owner.id}::uuid, ${cris.id}::uuid)`,
    );
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:bea",
    ]);

    await db.execute(
      sql`INSERT INTO blocks (blocker_id, blocked_id) VALUES (${bea.id}::uuid, ${owner.id}::uuid)`,
    );
    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });

    await db.execute(sql`DELETE FROM mutes`);
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:cris",
    ]);

    await db.execute(sql`DELETE FROM blocks`);
    await db.execute(
      sql`INSERT INTO blocks (blocker_id, blocked_id) VALUES (${owner.id}::uuid, ${cris.id}::uuid)`,
    );
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:bea",
    ]);
  });

  it("hides the notice of an adult title while the author has not turned adult titles on", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await db.execute(
      sql`UPDATE media_items SET adult = true WHERE id = ${event.mediaId}::uuid`,
    );

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });

    await db.execute(
      sql`UPDATE users SET adult_content_at = now() WHERE id = ${owner.id}::uuid`,
    );
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:bea",
    ]);
  });

  it("never shows a notice about a title a person made for themselves", async () => {
    const owner = await person("owner");
    const bea = await person("bea");
    const event = await eventOf(owner, { mediaType: "custom" });
    // Written by hand: a custom title cannot be liked, so only an old or forged row could say so.
    await db.execute(sql`
      INSERT INTO likes (user_id, activity_id) VALUES (${bea.id}::uuid, ${event.id}::uuid)`);
    await db.insert(notifications).values({
      userId: owner.id,
      type: "like.received",
      payload: { activityId: event.id, likerIds: [bea.id] },
      dedupeKey: `like:${event.id}`,
    });

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("never shows a notice whose event belongs to somebody else", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    // A row that points at an event of another person (forged or moved) shows nothing.
    await db.execute(
      sql`UPDATE notifications SET user_id = ${bea.id}::uuid WHERE user_id = ${owner.id}::uuid`,
    );

    expect((await inbox(bea)).items).toEqual([]);
  });

  it("hides the notice of a review while a moderator has it removed", async () => {
    const { owner, bea } = await scene();
    const event = await eventOf(owner, { type: "reviewed" });
    // A review is shown to others only once its author's account is a day old (ADR-053).
    await db.execute(
      sql`UPDATE users SET created_at = now() - interval '2 days' WHERE id = ${owner.id}::uuid`,
    );
    await db.execute(sql`
      INSERT INTO reviews (user_id, media_id, body, fingerprint, visibility, activity_id)
      VALUES (${owner.id}::uuid, ${event.mediaId}::uuid, repeat('a', 500), repeat('0', 64),
              'public', ${event.id}::uuid)`);
    expect(await setLike(db, bea.id, event.id, true)).toEqual({ likes: 1 });
    expect((await inbox(owner)).items).toEqual([
      "like.received:reviewed:1:bea",
    ]);

    await db.execute(
      sql`UPDATE reviews SET removed_at = now() WHERE activity_id = ${event.id}::uuid`,
    );
    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });

    await db.execute(
      sql`UPDATE reviews SET removed_at = NULL WHERE activity_id = ${event.id}::uuid`,
    );
    expect((await inbox(owner)).items).toEqual([
      "like.received:reviewed:1:bea",
    ]);
  });

  it("hides the notice when its event is deleted", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);

    await db.execute(sql`DELETE FROM activity WHERE id = ${event.id}::uuid`);

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("reads the kind of the event and its payload, for a review and a rewatch", async () => {
    const owner = await person("owner");
    const bea = await person("bea");
    await follow(bea, owner);
    const event = await eventOf(owner, { type: "started" });
    await db.execute(
      sql`UPDATE activity SET payload = '{"rewatch": true}'::jsonb WHERE id = ${event.id}::uuid`,
    );
    await setLike(db, bea.id, event.id, true);

    const [row] = await listNotifications(db, owner.id, "en");

    expect(row?.like).toEqual({
      eventType: "started",
      eventPayload: { rewatch: true },
      mediaId: event.mediaId,
      mediaType: "anime",
      mediaTitle: "Frieren",
      count: 1,
      username: "bea",
    });
  });
});

describe("a like notice and the account erasure and export (SAG-271)", () => {
  it("takes an erased liker out of the list and the count; an erased author loses their notices", async () => {
    const { owner, bea, cris, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    await setLike(db, cris.id, event.id, true);

    expect(await eraseAccount(db, "user_bea")).toBe(true);

    expect((await pickOne()).payload).toEqual({
      activityId: event.id,
      likerIds: [cris.id],
    });
    expect((await inbox(owner)).items).toEqual([
      "like.received:completed:1:cris",
    ]);

    expect(await eraseAccount(db, "user_owner")).toBe(true);
    expect(await rows()).toEqual([]);
  });

  it("hides a notice whose liker is marked erased before the erasure ends", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);

    await db.execute(
      sql`UPDATE users SET deleted_at = now() WHERE id = ${bea.id}::uuid`,
    );

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("exports the notice without the ids of the people who liked", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);

    const exported = (await exportAccount(db, owner.id))?.notifications;

    expect(exported?.map((row) => [row.type, row.payload])).toEqual([
      ["like.received", { activityId: event.id }],
    ]);
    expect(JSON.stringify(exported)).not.toContain(bea.id);
  });

  it("leaves the other rows of the erased person's notices alone", async () => {
    const { owner, bea, event } = await scene();
    await setLike(db, bea.id, event.id, true);
    const [other] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`username = 'cris'`);
    await db.insert(notifications).values({
      userId: other?.id ?? owner.id,
      type: "import.finished",
      payload: { imported: 1, problems: 0 },
      dedupeKey: "import:1",
    });

    await eraseAccount(db, "user_bea");

    expect((await rows()).map((row) => row.type).sort()).toEqual([
      "import.finished",
      "like.received",
    ]);
  });
});
