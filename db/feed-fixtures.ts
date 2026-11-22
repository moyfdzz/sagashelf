import { sql } from "drizzle-orm";

import type { Level } from "../server/social/can-view";
import type { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// The people and events of the integration tests of the feed (SAG-22, SAG-272).

export type Person = { id: string; username: string };

export function feedFixtures(db: ReturnType<typeof createTestDb>["db"]) {
  const { newUser, newMedia } = factories(db);
  let minutes = 0;

  /** Empties the database; the events start at the same minute again. */
  async function reset() {
    await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
    minutes = 0;
  }

  /**
   * A person with the given profile. A new account is held out of the tab of everyone for a day
   * (ADR-053), so `ageHours` makes it that old.
   */
  async function person(
    privacy: Level = "public",
    ageHours = 0,
  ): Promise<Person> {
    const row = await newUser({ privacy });
    if (ageHours > 0) {
      await db.execute(sql`
        UPDATE users SET created_at = now() - make_interval(hours => ${ageHours})
        WHERE id = ${row.id}::uuid`);
    }
    return { id: row.id, username: row.username };
  }

  async function follow(follower: Person, followee: Person) {
    await db.execute(
      sql`INSERT INTO follows (follower_id, followee_id) VALUES (${follower.id}::uuid, ${followee.id}::uuid)`,
    );
  }

  /**
   * An event of `actor` on a new title with an entry of the given level. Each one is a minute later
   * than the one before, so the order of the feed is the order they were made in.
   */
  async function eventOf(
    actor: Person,
    options: {
      event?: Level;
      entry?: Level;
      type?: string;
      mediaType?: "anime" | "custom";
    } = {},
  ): Promise<{ id: string; mediaId: string }> {
    const media = await newMedia({
      type: options.mediaType ?? "anime",
      title: `Title ${minutes}`,
    });
    // Written by hand: `addEntry` refuses a custom title, and the test of that rule needs an entry.
    await db.execute(sql`
      INSERT INTO library_entries (user_id, media_id, status, visibility)
      VALUES (${actor.id}::uuid, ${media.id}::uuid, 'completed',
              ${options.entry ?? "public"}::privacy_level)`);
    minutes += 1;
    const { rows } = await db.execute(sql`
      INSERT INTO activity (actor_id, type, media_id, payload, visibility, created_at)
      VALUES (${actor.id}::uuid, ${options.type ?? "completed"}::activity_type, ${media.id}::uuid,
              '{}'::jsonb, ${options.event ?? "public"}::privacy_level,
              '2026-11-20T00:00:00Z'::timestamptz + ${minutes} * interval '1 minute')
      RETURNING id`);
    return { id: String(rows[0]?.id), mediaId: media.id };
  }

  return { newMedia, reset, person, follow, eventOf };
}
