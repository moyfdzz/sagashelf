import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  feedPageSize,
  likesForExport,
  readFeed,
  setLike,
  type FeedCursor,
} from "../server/db/feed";
import type { ProfileDb } from "../server/db/profile";
import type { Level } from "../server/social/can-view";
import { feedFixtures, type Person } from "./feed-fixtures";
import { reviewFixtures } from "./review-fixtures";
import { createTestDb } from "./test-database";

const { db, pool } = createTestDb();
const { newMedia, reset, person, follow, eventOf } = feedFixtures(db);
// The reviews of a test are written through the real `saveReview`.
const reviews = reviewFixtures(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await reset();
});

const followingIds = async (viewer: Person) =>
  (await readFeed(db, viewer.id, "es", "following", null)).events.map(
    (event) => event.id,
  );

// SAG-272, ADR-062: the tab "everyone", only what a stranger may see.
describe("the tab of everyone", () => {
  /** A person whose account is two days old, past the hold on new accounts (ADR-053). */
  const aged = (privacy: Level = "public") => person(privacy, 48);

  const everyoneOf = async (viewer: Person, before: FeedCursor | null = null) =>
    readFeed(db, viewer.id, "es", "everyone", before);

  const everyoneIds = async (viewer: Person) =>
    (await everyoneOf(viewer)).events.map((event) => event.id);

  it("shows a public event of somebody the viewer does not follow", async () => {
    const [ana, bea] = [await aged(), await aged()];
    const event = await eventOf(ana);

    expect((await everyoneOf(bea)).events).toEqual([
      expect.objectContaining({
        id: event.id,
        level: "public",
        mine: false,
        actor: expect.objectContaining({ username: ana.username }),
      }),
    ]);
    // The other tab still shows only the people followed.
    expect(await followingIds(bea)).toEqual([]);
  });

  // Written by hand from ADR-031: a stranger sees only what is public at every level, and in this
  // tab even a friend is shown only that.
  it.each<[Level, Level, Level, boolean]>([
    // event, entry, profile, shown
    ["public", "public", "public", true],
    ["friends", "public", "public", false],
    ["public", "friends", "public", false],
    ["public", "public", "friends", false],
    ["private", "public", "public", false],
    ["public", "private", "public", false],
    ["public", "public", "private", false],
  ])(
    "event %s, entry %s, profile %s: shown %s, to a stranger and to a friend",
    async (eventLevel, entryLevel, profileLevel, shown) => {
      const ana = await aged(profileLevel);
      const [stranger, friend] = [await aged(), await aged()];
      await follow(friend, ana);
      await follow(ana, friend);
      const event = await eventOf(ana, {
        event: eventLevel,
        entry: entryLevel,
      });

      expect(await everyoneIds(stranger)).toEqual(shown ? [event.id] : []);
      expect(await everyoneIds(friend)).toEqual(shown ? [event.id] : []);
    },
  );

  it("keeps an account out until it is a day old", async () => {
    const ana = await person("public", 23);
    const bea = await aged();
    const event = await eventOf(ana);

    expect(await everyoneIds(bea)).toEqual([]);

    await db.execute(sql`
      UPDATE users SET created_at = now() - make_interval(hours => 25)
      WHERE id = ${ana.id}::uuid`);

    expect(await everyoneIds(bea)).toEqual([event.id]);
  });

  it("hides a muted person, a block either way, and an erased author", async () => {
    const [ana, cris, muter, blocker, blocked] = [
      await aged(),
      await aged(),
      await aged(),
      await aged(),
      await aged(),
    ];
    await eventOf(ana);
    const crisEvent = await eventOf(cris);
    await db.execute(sql`
      INSERT INTO mutes (muter_id, muted_id) VALUES (${muter.id}::uuid, ${ana.id}::uuid)`);
    await db.execute(sql`
      INSERT INTO blocks (blocker_id, blocked_id) VALUES
        (${blocker.id}::uuid, ${ana.id}::uuid), (${ana.id}::uuid, ${blocked.id}::uuid)`);

    expect(await everyoneIds(muter)).toEqual([crisEvent.id]);
    expect(await everyoneIds(blocker)).toEqual([crisEvent.id]);
    expect(await everyoneIds(blocked)).toEqual([crisEvent.id]);

    await db.execute(
      sql`UPDATE users SET deleted_at = now() WHERE id = ${cris.id}::uuid`,
    );

    expect(await everyoneIds(muter)).toEqual([]);
  });

  it("never shows a title a person made for themselves, nor a kind the feed does not show", async () => {
    const [ana, bea] = [await aged(), await aged()];
    await eventOf(ana, { mediaType: "custom" });
    await eventOf(ana, { type: "list_created" });

    expect(await everyoneIds(bea)).toEqual([]);
  });

  it("shows the kinds of the feed that are not reviews", async () => {
    const [ana, bea] = [await aged(), await aged()];
    const made: string[] = [];
    for (const type of [
      "started",
      "progressed",
      "completed",
      "dropped",
      "rated",
    ]) {
      made.push((await eventOf(ana, { type })).id);
    }

    expect(await everyoneIds(bea)).toEqual(made.reverse());
  });

  it("shows the viewer only their own events a stranger may see (ADR-062)", async () => {
    const ana = await aged();
    const open = await eventOf(ana);
    await eventOf(ana, { entry: "friends" });
    await eventOf(ana, { entry: "private" });

    expect((await everyoneOf(ana)).events).toEqual([
      expect.objectContaining({ id: open.id, level: "public", mine: true }),
    ]);
  });

  it("shows a public review, and never one that is not public or was removed, not even to its author", async () => {
    const [ana, bea] = [await aged(), await aged()];
    const open = await reviews.titleOf(ana);
    const friendsOnly = await reviews.titleOf(ana);
    const removed = await reviews.titleOf(ana);
    await reviews.review(ana, open);
    await reviews.review(ana, friendsOnly, { visibility: "friends" });
    await reviews.review(ana, removed);
    await db.execute(sql`
      UPDATE reviews SET removed_at = now() WHERE media_id = ${removed}::uuid`);

    const shownTo = async (viewer: Person) =>
      (await everyoneOf(viewer)).events.map((event) => event.media.id);

    expect(await shownTo(bea)).toEqual([open]);
    expect(await shownTo(ana)).toEqual([open]);
  });

  // A review has its own level (ADR-053): the title page shows a public review to a stranger
  // whatever the entry and a Private profile, and never one of a Total privacy profile. The tab
  // shows the same. Written by hand from ADR-053.
  it.each<[Level, Level, Level, boolean]>([
    // review, entry, profile, shown
    ["public", "private", "public", true],
    ["public", "public", "friends", true],
    ["public", "private", "friends", true],
    ["public", "public", "private", false],
    ["friends", "public", "public", false],
    ["private", "public", "public", false],
  ])(
    "a review %s on an entry %s of a profile %s: shown %s",
    async (reviewLevel, entryLevel, profileLevel, shown) => {
      const ana = await aged(profileLevel);
      const bea = await aged();
      const mediaId = await reviews.titleOf(ana, { entry: entryLevel });
      await reviews.review(ana, mediaId, { visibility: reviewLevel });

      const ids = (await everyoneOf(bea)).events.map((event) => event.media.id);
      expect(ids).toEqual(shown ? [mediaId] : []);
    },
  );

  it("reads newest first across people, a page at a time", async () => {
    const people = [await aged(), await aged(), await aged()];
    const viewer = await aged();
    const made: string[] = [];
    for (let index = 0; index < feedPageSize + 5; index += 1) {
      const actor = people[index % people.length];
      if (actor) made.push((await eventOf(actor)).id);
    }
    const newestFirst = [...made].reverse();

    const first = await everyoneOf(viewer);
    expect(first.events.map((event) => event.id)).toEqual(
      newestFirst.slice(0, feedPageSize),
    );
    const second = await everyoneOf(viewer, first.next);
    expect(second.events.map((event) => event.id)).toEqual(
      newestFirst.slice(feedPageSize),
    );
    expect(second.next).toBeNull();
  });

  it("lets a stranger like an event of the tab, and tells the author", async () => {
    const [ana, bea] = [await aged(), await aged()];
    const event = await eventOf(ana);
    const hidden = await eventOf(ana, { entry: "friends" });

    expect(await setLike(db, bea.id, event.id, true)).toEqual({ likes: 1 });
    expect(await setLike(db, bea.id, hidden.id, true)).toBeNull();
    expect((await everyoneOf(bea)).events).toEqual([
      expect.objectContaining({ id: event.id, likes: 1, liked: true }),
    ]);
    const key = `like:${event.id}`;
    const { rows } = await db.execute(sql`
      SELECT payload->'likerIds' AS likers FROM notifications
      WHERE user_id = ${ana.id}::uuid AND dedupe_key = ${key}`);
    expect(rows.map((row) => row.likers)).toEqual([[bea.id]]);
  });

  /**
   * 50,000 events of one person, one in ten public, so reading the whole table or the whole index
   * would be the slow plan; and something that runs a statement under EXPLAIN and keeps the plan.
   */
  async function manyEvents() {
    const [ana, bea] = [await aged(), await aged()];
    const media = await newMedia({ type: "anime", title: "Many" });
    await db.execute(sql`
      INSERT INTO library_entries (user_id, media_id, status, visibility)
      VALUES (${ana.id}::uuid, ${media.id}::uuid, 'completed', 'public')`);
    await db.execute(sql`
      INSERT INTO activity (actor_id, type, media_id, visibility, created_at)
      SELECT ${ana.id}::uuid, 'progressed', ${media.id}::uuid,
             (CASE WHEN g % 10 = 0 THEN 'public' ELSE 'private' END)::privacy_level,
             '2026-01-01T00:00:00Z'::timestamptz + g * interval '1 second'
      FROM generate_series(1, 50000) AS g`);
    await db.execute(sql`ANALYZE activity`);
    const plan: string[] = [];
    const explainer = {
      async execute(query: SQL) {
        const { rows } = await db.execute(sql`EXPLAIN ${query}`);
        plan.push(...rows.map((row) => String(row["QUERY PLAN"])));
        return { rows: [] };
      },
    };
    return { ana, bea, plan, explainer };
  }

  it("reads the public events of the whole site through activity_public_feed_idx", async () => {
    const { bea, plan, explainer } = await manyEvents();

    // The newest page and a later one.
    await readFeed(explainer, bea.id, "es", "everyone", null);
    await readFeed(explainer, bea.id, "es", "everyone", {
      micros: "1767225600000000",
      id: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    });

    const text = plan.join("\n");
    expect(text).not.toContain("Seq Scan on activity");
    expect(text.match(/activity_public_feed_idx/g)).toHaveLength(2);
    // The later page starts reading the index at the cursor.
    expect(text).toMatch(/Index Cond: \(+created_at </);
  });

  it("reads each liked event of the export by its id, never the whole tab", async () => {
    const { ana, bea, plan, explainer } = await manyEvents();
    const { rows } = await db.execute(sql`
      SELECT id FROM activity WHERE actor_id = ${ana.id}::uuid AND visibility = 'public' LIMIT 1`);
    await setLike(db, bea.id, String(rows[0]?.id), true);

    await likesForExport(explainer as unknown as ProfileDb, bea.id);

    const text = plan.join("\n");
    expect(text).not.toContain("Seq Scan on activity");
    expect(text).not.toContain("activity_public_feed_idx");
  });
});
