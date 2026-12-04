import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { announceNewEpisodes } from "../server/db/episode-alerts";
import {
  libraryEntries,
  mediaNextEpisode,
  notifications,
  outbox,
  users,
  webhookEndpoints,
} from "../server/db/schema";
import { claimDueEvents } from "../server/db/webhooks";
import { fakeWebhookUrl } from "../server/testing/discord";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-168 (ADR-040): a suspended or banned account gets no episode alert, in the app or on Discord,
// and a message queued for it before the restriction is not delivered while it lasts.

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE users, media_items, outbox, webhook_endpoints RESTART IDENTITY CASCADE`,
  );
});

const now = new Date("2026-11-10T12:00:00Z");
const hoursAgo = (hours: number, from: Date = now) =>
  new Date(from.getTime() - hours * 60 * 60 * 1000);
// The outbox is written with the clock of the database, which can be a fraction of a second ahead of
// this process (it is, in Docker), so a claim uses a time clearly after it.
const anHourFromNow = () => new Date(Date.now() + 60 * 60 * 1000);

let tvmazeId = 0;

/** A series whose next episode came out at `airStamp`, followed by each of `people`. */
async function seriesFollowedBy(airStamp: Date, people: { id: string }[]) {
  const media = await newMedia({ type: "series", title: "Severance" });
  tvmazeId += 1;
  await db.insert(mediaNextEpisode).values({
    mediaId: media.id,
    tvmazeId,
    showStatus: "Running",
    airDate: airStamp.toISOString().slice(0, 10),
    airStamp,
    season: 1,
    number: 1,
    nextCheckAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
  });
  for (const person of people) {
    await db
      .insert(libraryEntries)
      .values({ userId: person.id, mediaId: media.id, status: "in_progress" });
  }
  return media;
}

/** A person with a Discord webhook that asked for the episodes. */
async function personWithWebhook(
  moderationStatus: "active" | "suspended" | "banned" = "active",
) {
  const person = await newUser({ moderationStatus });
  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      userId: person.id,
      kind: "discord",
      url: fakeWebhookUrl,
      eventTypes: ["episode.aired"],
    })
    .returning();
  if (!endpoint) throw new Error("The endpoint was not created");
  return { person, endpoint };
}

const setStatus = (userId: string, status: "active" | "suspended") =>
  db
    .update(users)
    .set({ moderationStatus: status })
    .where(eq(users.id, userId));

const notificationsOf = (userId: string) =>
  db.select().from(notifications).where(eq(notifications.userId, userId));
const queuedFor = (endpointId: string) =>
  db.select().from(outbox).where(eq(outbox.endpointId, endpointId));

describe("episode alerts of a restricted account (SAG-168)", () => {
  it.each(["suspended", "banned"] as const)(
    "tell nobody who is %s, in the app or on Discord, and still tell an active person",
    async (status) => {
      const restricted = await personWithWebhook(status);
      const active = await personWithWebhook();
      await seriesFollowedBy(hoursAgo(1), [restricted.person, active.person]);

      const summary = await announceNewEpisodes(db, now);

      expect(summary).toEqual({ episodes: 1, messages: 1, notifications: 1 });
      expect(await notificationsOf(restricted.person.id)).toHaveLength(0);
      expect(await queuedFor(restricted.endpoint.id)).toHaveLength(0);
      expect(await notificationsOf(active.person.id)).toHaveLength(1);
      expect(await queuedFor(active.endpoint.id)).toHaveLength(1);
    },
  );

  it("after a lift, tell the next episode and not the one that came out during the suspension", async () => {
    const { person, endpoint } = await personWithWebhook("suspended");
    const show = await seriesFollowedBy(hoursAgo(2), [person]);

    await announceNewEpisodes(db, now);
    await setStatus(person.id, "active");
    const again = await announceNewEpisodes(db, now);

    expect(again).toEqual({ episodes: 0, messages: 0, notifications: 0 });
    expect(await notificationsOf(person.id)).toHaveLength(0);

    const later = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    await db
      .update(mediaNextEpisode)
      .set({ airStamp: hoursAgo(1, later), number: 2 })
      .where(eq(mediaNextEpisode.mediaId, show.id));
    const next = await announceNewEpisodes(db, later);

    expect(next).toEqual({ episodes: 1, messages: 1, notifications: 1 });
    expect(await notificationsOf(person.id)).toHaveLength(1);
    expect(await queuedFor(endpoint.id)).toHaveLength(1);
  });
});

describe("delivery of a message queued before a restriction (SAG-168)", () => {
  it("waits without using a try while the account is suspended, and goes once it is lifted", async () => {
    const restricted = await personWithWebhook();
    const active = await personWithWebhook();
    await seriesFollowedBy(hoursAgo(1), [restricted.person, active.person]);
    await announceNewEpisodes(db, now);
    await setStatus(restricted.person.id, "suspended");

    const whileSuspended = await claimDueEvents(db, 10, anHourFromNow());

    expect(whileSuspended.map((event) => event.endpointId)).toEqual([
      active.endpoint.id,
    ]);
    const [waiting] = await queuedFor(restricted.endpoint.id);
    expect(waiting).toMatchObject({ status: "pending", attempts: 0 });

    await setStatus(restricted.person.id, "active");
    const afterLift = await claimDueEvents(db, 10, anHourFromNow());

    expect(afterLift.map((event) => event.endpointId)).toEqual([
      restricted.endpoint.id,
    ]);
  });

  it("is given up on as expired when the restriction outlasts it, like any old message", async () => {
    const { person, endpoint } = await personWithWebhook();
    await seriesFollowedBy(hoursAgo(1), [person]);
    await announceNewEpisodes(db, now);
    await setStatus(person.id, "suspended");

    const fourDaysLater = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    expect(await claimDueEvents(db, 10, fourDaysLater)).toHaveLength(0);

    const [row] = await queuedFor(endpoint.id);
    expect(row).toMatchObject({ status: "failed", lastError: "expired" });
  });
});
