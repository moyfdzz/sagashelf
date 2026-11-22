import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { blockUser, muteUser, unmuteUser } from "../server/db/blocks-mutes";
import { eraseAccount } from "../server/db/erase-user";
import {
  acceptRequest,
  declineRequest,
  requestFollow,
} from "../server/db/follow-requests";
import { followUser, unfollowUser } from "../server/db/follows";
import { findHeaderFacts } from "../server/db/header-facts";
import {
  countUnread,
  listNotifications,
  markAllRead,
} from "../server/db/notifications";
import { blocks, notifications, users } from "../server/db/schema";
import type { Level } from "../server/social/can-view";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/**
 * The notices about follows (SAG-160, ADR-060): who is told, when nothing is written, and when an
 * old notice hides. The expected rows are written by hand, never asked of the code under test.
 */

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

const person = (username: string, privacy: Level = "public") =>
  newUser({
    username,
    privacy,
    clerkId: `user_${username}`,
    emailCanonical: `${username}@example.test`,
  });

/** Every notification as "owner:type:key", sorted, so a test states the whole table in one line. */
const table = async () => {
  const names = new Map(
    (await db.select().from(users)).map((user) => [user.id, user.username]),
  );
  return (await db.select().from(notifications))
    .map((row) => `${names.get(row.userId)}:${row.type}`)
    .sort();
};

/** What the inbox, the count and the header say to one person. */
const inbox = async (user: { id: string; clerkId: string }) => ({
  items: (await listNotifications(db, user.id, "es")).map(
    (row) => `${row.type}:${row.actorUsername}`,
  ),
  unread: await countUnread(db, user.id),
  header: (await findHeaderFacts(db, user.clerkId))?.unread,
});

describe("a follow tells the person followed (SAG-160)", () => {
  it("writes one notice for a new follow, with the follower's id only, and the inbox shows the username", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");

    expect(await followUser(db, ana.id, "owner_public")).toBe("followed");

    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(owner.id);
    expect(rows[0]?.type).toBe("follow.created");
    expect(rows[0]?.payload).toEqual({ actorId: ana.id });
    expect(rows[0]?.dedupeKey).toBe(`follow:${ana.id}`);
    expect(await inbox(owner)).toEqual({
      items: ["follow.created:ana"],
      unread: 1,
      header: 1,
    });
    // The follower is told nothing.
    expect(await inbox(ana)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("tells once: a repeated follow, and an unfollow then a follow again, write nothing more", async () => {
    await person("owner_public");
    const ana = await person("ana");

    await followUser(db, ana.id, "owner_public");
    await followUser(db, ana.id, "owner_public");
    await unfollowUser(db, ana.id, "owner_public");
    expect(await followUser(db, ana.id, "owner_public")).toBe("followed");

    expect(await table()).toEqual(["owner_public:follow.created"]);
  });

  it("writes nothing for a follow that was already there, even after its notice was cleaned up", async () => {
    await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");
    // The hourly job deletes notices older than 30 days; the follow stays.
    await db.delete(notifications);

    expect(await followUser(db, ana.id, "owner_public")).toBe("followed");

    expect(await table()).toEqual([]);
  });

  it("writes nothing when the person followed muted the follower, and the follow still happens", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await muteUser(db, owner.id, "ana");

    expect(await followUser(db, ana.id, "owner_public")).toBe("followed");

    expect(await table()).toEqual([]);
  });

  it("writes nothing for a follow that is refused: a block either way, a Private or hidden profile", async () => {
    const owner = await person("owner_public");
    const blocked = await person("blocked");
    const blocker = await person("blocker");
    const ana = await person("ana");
    await person("owner_friends", "friends");
    await person("owner_hidden", "private");
    await db
      .insert(blocks)
      .values({ blockerId: owner.id, blockedId: blocked.id });
    await db
      .insert(blocks)
      .values({ blockerId: blocker.id, blockedId: owner.id });

    expect(await followUser(db, blocked.id, "owner_public")).toBe(
      "unavailable",
    );
    expect(await followUser(db, blocker.id, "owner_public")).toBe(
      "unavailable",
    );
    expect(await followUser(db, ana.id, "owner_friends")).toBe("unavailable");
    expect(await followUser(db, ana.id, "owner_hidden")).toBe("unavailable");

    expect(await table()).toEqual([]);
  });

  it("shows the username the follower has now, after a rename", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");

    await db
      .update(users)
      .set({ username: "ana_renamed" })
      .where(eq(users.id, ana.id));

    expect((await inbox(owner)).items).toEqual(["follow.created:ana_renamed"]);
  });
});

describe("an old follow notice hides when its person may no longer be shown (SAG-160)", () => {
  it("hides from the inbox, the count, the header and the export after a block, in either direction", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    const ben = await person("ben");
    await followUser(db, ana.id, "owner_public");
    await followUser(db, ben.id, "owner_public");

    await blockUser(db, owner.id, "ana");
    await db.insert(blocks).values({ blockerId: ben.id, blockedId: owner.id });

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
    expect((await exportAccount(db, owner.id))?.notifications).toEqual([]);
  });

  it("hides while the follower is hidden (Total privacy, which a ban also sets) and shows again after", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");

    await db
      .update(users)
      .set({ privacy: "private" })
      .where(eq(users.id, ana.id));
    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });

    await db
      .update(users)
      .set({ privacy: "friends" })
      .where(eq(users.id, ana.id));
    expect(await inbox(owner)).toEqual({
      items: ["follow.created:ana"],
      unread: 1,
      header: 1,
    });
  });

  it("hides while the owner mutes the follower, and shows again after the unmute", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");

    await muteUser(db, owner.id, "ana");
    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });

    await unmuteUser(db, owner.id, "ana");
    expect((await inbox(owner)).unread).toBe(1);
  });

  it("is not marked read by Mark all while hidden, so it comes back as new", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");
    await db
      .update(users)
      .set({ privacy: "private" })
      .where(eq(users.id, ana.id));

    expect(await markAllRead(db, owner.id)).toBe(0);

    await db
      .update(users)
      .set({ privacy: "public" })
      .where(eq(users.id, ana.id));
    expect(await inbox(owner)).toEqual({
      items: ["follow.created:ana"],
      unread: 1,
      header: 1,
    });
  });

  it("hides a notice of an account marked erased, whatever its level", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    await followUser(db, ana.id, "owner_public");

    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, ana.id));

    expect(await inbox(owner)).toEqual({ items: [], unread: 0, header: 0 });
  });

  it("is deleted when the follower erases their account, and the other notices stay", async () => {
    const owner = await person("owner_public");
    const ana = await person("ana");
    const ben = await person("ben");
    await followUser(db, ana.id, "owner_public");
    await followUser(db, ben.id, "owner_public");

    expect(await eraseAccount(db, "user_ana")).toBe(true);

    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.payload)).toEqual([{ actorId: ben.id }]);
    expect((await inbox(owner)).items).toEqual(["follow.created:ben"]);
  });
});

describe("accepting a request tells the requester (SAG-160)", () => {
  it("tells the requester it was accepted, and tells the owner nothing", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana", "friends");
    await requestFollow(db, ana.id, "owner_private");

    expect(await acceptRequest(db, owner.id, "ana", false)).toBe(true);

    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(ana.id);
    expect(rows[0]?.type).toBe("follow.accepted");
    expect(rows[0]?.payload).toEqual({
      actorId: owner.id,
      followedBack: false,
    });
    expect(await inbox(ana)).toEqual({
      items: ["follow.accepted:owner_private"],
      unread: 1,
      header: 1,
    });
  });

  it("says in the same notice that the owner follows back a Public requester", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana");
    await requestFollow(db, ana.id, "owner_private");

    await acceptRequest(db, owner.id, "ana", true);

    const rows = await db.select().from(notifications);
    expect(rows.map((row) => [row.type, row.payload])).toEqual([
      ["follow.accepted", { actorId: owner.id, followedBack: true }],
    ]);
  });

  it("says the owner follows the requester when they already did before the request", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana");
    await followUser(db, owner.id, "ana");
    await requestFollow(db, ana.id, "owner_private");

    await acceptRequest(db, owner.id, "ana", false);

    // Ana also has the notice of that earlier follow; this test reads the acceptance only.
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, "follow.accepted"));
    expect(rows.map((row) => [row.type, row.payload])).toEqual([
      ["follow.accepted", { actorId: owner.id, followedBack: true }],
    ]);
  });

  it("replaces the line of an earlier acceptance and makes it unread again", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana");
    await requestFollow(db, ana.id, "owner_private");
    await acceptRequest(db, owner.id, "ana", false);
    await markAllRead(db, ana.id);
    await unfollowUser(db, ana.id, "owner_private");
    await requestFollow(db, ana.id, "owner_private");

    await acceptRequest(db, owner.id, "ana", true);

    const rows = await db.select().from(notifications);
    expect(rows.map((row) => [row.type, row.payload, row.readAt])).toEqual([
      ["follow.accepted", { actorId: owner.id, followedBack: true }, null],
    ]);
  });

  it("writes nothing when the requester muted the owner, nor for a decline", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana");
    const ben = await person("ben");
    await requestFollow(db, ana.id, "owner_private");
    await requestFollow(db, ben.id, "owner_private");
    await muteUser(db, ana.id, "owner_private");

    expect(await acceptRequest(db, owner.id, "ana", false)).toBe(true);
    expect(await declineRequest(db, owner.id, "ben")).toBe(true);

    expect(await table()).toEqual([]);
  });

  it("exports the notice without the id of the other person", async () => {
    const owner = await person("owner_private", "friends");
    const ana = await person("ana");
    await requestFollow(db, ana.id, "owner_private");
    await acceptRequest(db, owner.id, "ana", false);

    const exported = (await exportAccount(db, ana.id))?.notifications;

    expect(exported?.map((row) => [row.type, row.payload])).toEqual([
      ["follow.accepted", { followedBack: false }],
    ]);
  });
});
