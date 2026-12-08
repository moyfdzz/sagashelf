import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { maxTitlesPerMessage } from "../server/db/episode-alerts";
import {
  libraryEntries,
  mediaMangaupdates,
  notifications,
  outbox,
  webhookEndpoints,
} from "../server/db/schema";
import { setAdultContent } from "../server/db/adult-setting";
import { setEntryNotifyNewEpisodes } from "../server/db/library";
import {
  announceNewVolumes,
  maxNewVolumesAtOnce,
} from "../server/db/volume-alerts";
import { fakeWebhookUrl } from "../server/testing/discord";
import { discordMessage } from "../server/webhooks/message";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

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

let seriesId = 0;

/**
 * A manga linked to a MangaUpdates series, with the count of that series and the last volume told
 * (null: nothing told yet).
 */
async function manga(
  title: string,
  count: { volumes: number | null; told: number | null },
  titles: Record<string, string> = {},
) {
  const media = await newMedia({ type: "manga", title, titles });
  seriesId += 1;
  await db.execute(sql`
    UPDATE media_items SET cross_ids = jsonb_build_object('mangaupdates', ${String(seriesId)}::text)
    WHERE id = ${media.id}::uuid
  `);
  await db.insert(mediaMangaupdates).values({
    mediaId: media.id,
    seriesId,
    volumeCount: count.volumes,
    announcedCount: count.told,
    nextCheckAt: new Date(),
  });
  return media;
}

const reading = (
  userId: string,
  mediaId: string,
  status: typeof libraryEntries.$inferInsert.status = "in_progress",
) => db.insert(libraryEntries).values({ userId, mediaId, status });

async function endpoint(userId: string, eventTypes = ["volume.released"]) {
  const [row] = await db
    .insert(webhookEndpoints)
    .values({ userId, kind: "discord", url: fakeWebhookUrl, eventTypes })
    .returning();
  if (!row) throw new Error("The endpoint was not created");
  return row;
}

const queued = () => db.select().from(outbox).orderBy(asc(outbox.createdAt));
const toldOf = async (mediaId: string) =>
  (
    await db
      .select({ told: mediaMangaupdates.announcedCount })
      .from(mediaMangaupdates)
      .where(eq(mediaMangaupdates.mediaId, mediaId))
  )[0]?.told;
const noticesOf = (userId: string) =>
  db
    .select({ type: notifications.type, payload: notifications.payload })
    .from(notifications)
    .where(eq(notifications.userId, userId));

describe("announceNewVolumes (SAG-103)", () => {
  it("tells a reader once that a new volume is out, inside the app and to the endpoint that asked", async () => {
    const person = await newUser();
    const ep = await endpoint(person.id);
    const chainsaw = await manga("Chainsaw Man", { volumes: 24, told: 23 });
    await reading(person.id, chainsaw.id);

    expect(await announceNewVolumes(db)).toEqual({
      series: 1,
      messages: 1,
      notifications: 1,
    });
    expect(await toldOf(chainsaw.id)).toBe(24);
    const rows = await queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "volume.released",
      endpointId: ep.id,
      status: "pending",
      payload: {
        locale: "es",
        total: 1,
        volumes: [{ title: "Chainsaw Man", first: 24, last: 24 }],
      },
    });
    expect(await noticesOf(person.id)).toEqual([
      {
        type: "volume.released",
        payload: {
          locale: "es",
          mediaId: chainsaw.id,
          title: "Chainsaw Man",
          titles: { es: "Chainsaw Man", en: "Chainsaw Man" },
          first: 24,
          last: 24,
        },
      },
    ]);
    expect(
      discordMessage(String(rows[0]?.type), rows[0]?.payload ?? {})?.content,
    ).toBe(
      "SagaShelf: ya salió un tomo nuevo de lo que estás leyendo.\n• Chainsaw Man: tomo 24",
    );

    // A second run finds nothing new.
    expect(await announceNewVolumes(db)).toEqual({
      series: 0,
      messages: 0,
      notifications: 0,
    });
    expect(await queued()).toHaveLength(1);
  });

  it("takes the first count of a series as where it starts, with no alert", async () => {
    const person = await newUser();
    await endpoint(person.id);
    const berserk = await manga("Berserk", { volumes: 43, told: null });
    const unknown = await manga("Webtoon", { volumes: null, told: null });
    await reading(person.id, berserk.id);
    await reading(person.id, unknown.id);

    expect(await announceNewVolumes(db)).toEqual({
      series: 0,
      messages: 0,
      notifications: 0,
    });
    expect(await toldOf(berserk.id)).toBe(43);
    expect(await toldOf(unknown.id)).toBeNull();
  });

  it("tells several new volumes at once as a range, and marks a bigger jump with no alert", async () => {
    const person = await newUser();
    await endpoint(person.id);
    const two = await manga("Frieren", { volumes: 15, told: 13 });
    const fixed = await manga("One Piece", {
      volumes: 110 + maxNewVolumesAtOnce + 1,
      told: 110,
    });
    await reading(person.id, two.id);
    await reading(person.id, fixed.id);

    expect(await announceNewVolumes(db)).toMatchObject({ series: 1 });
    expect((await queued())[0]?.payload).toMatchObject({
      volumes: [{ title: "Frieren", first: 14, last: 15 }],
    });
    expect(await toldOf(fixed.id)).toBe(110 + maxNewVolumesAtOnce + 1);
  });

  it("never tells a fall, and keeps the mark so the same volume is not told twice", async () => {
    const person = await newUser();
    const fell = await manga("Monster", { volumes: 17, told: 18 });
    await reading(person.id, fell.id);

    expect(await announceNewVolumes(db)).toMatchObject({ series: 0 });
    expect(await toldOf(fell.id)).toBe(18);
  });

  it("marks but does not tell a count that belongs to a series MangaDex no longer gives", async () => {
    const person = await newUser();
    const moved = await manga("Vagabond", { volumes: 38, told: 37 });
    await reading(person.id, moved.id);
    await db.execute(sql`
      UPDATE media_items SET cross_ids = '{"mangaupdates": "999"}' WHERE id = ${moved.id}::uuid
    `);

    expect(await announceNewVolumes(db)).toMatchObject({
      series: 0,
      notifications: 0,
    });
    expect(await toldOf(moved.id)).toBe(38);
  });

  it("tells the same number again in the inbox and on Discord once the title moved to another series", async () => {
    const person = await newUser();
    await endpoint(person.id);
    const title = await manga("Vagabond", { volumes: 12, told: 11 });
    await reading(person.id, title.id);
    await announceNewVolumes(db);
    // MangaDex now gives another series, whose count was started at 11 and rose to 12.
    await db.execute(sql`
      UPDATE media_items SET cross_ids = '{"mangaupdates": "9999"}' WHERE id = ${title.id}::uuid
    `);
    await db.execute(sql`
      UPDATE media_mangaupdates SET series_id = 9999, announced_count = 11
      WHERE media_id = ${title.id}::uuid
    `);

    expect(await announceNewVolumes(db)).toEqual({
      series: 1,
      messages: 1,
      notifications: 1,
    });
    expect(await noticesOf(person.id)).toHaveLength(2);
  });

  it("tells only readers with the title in progress and its alerts on, and writes to an endpoint only when it asked", async () => {
    const reader = await newUser();
    const planner = await newUser();
    const muted = await newUser();
    const episodesOnly = await newUser();
    await endpoint(reader.id);
    await endpoint(episodesOnly.id, ["episode.aired"]);
    const title = await manga("Blue Lock", { volumes: 33, told: 32 });
    await reading(reader.id, title.id);
    await reading(planner.id, title.id, "planned");
    await reading(muted.id, title.id);
    await setEntryNotifyNewEpisodes(db, muted.id, title.id, false);
    await reading(episodesOnly.id, title.id);

    expect(await announceNewVolumes(db)).toEqual({
      series: 1,
      messages: 1,
      notifications: 2,
    });
    expect(await noticesOf(planner.id)).toEqual([]);
    expect(await noticesOf(muted.id)).toEqual([]);
    expect(await noticesOf(episodesOnly.id)).toHaveLength(1);
  });

  it("puts every series of a person in one message, with the rest counted", async () => {
    const person = await newUser();
    await endpoint(person.id);
    const count = maxTitlesPerMessage + 2;
    for (let index = 0; index < count; index += 1) {
      const title = await manga(`Manga ${String(index).padStart(2, "0")}`, {
        volumes: 2,
        told: 1,
      });
      await reading(person.id, title.id);
    }

    expect(await announceNewVolumes(db)).toMatchObject({
      series: count,
      messages: 1,
    });
    const payload = (await queued())[0]?.payload as {
      total: number;
      volumes: unknown[];
    };
    expect(payload.total).toBe(count);
    expect(payload.volumes).toHaveLength(maxTitlesPerMessage);
  });

  it("tells nobody whose account is suspended or banned, and an adult title only to who turned them on", async () => {
    const suspended = await newUser({ moderationStatus: "suspended" });
    const banned = await newUser({ moderationStatus: "banned" });
    const off = await newUser();
    const on = await newUser();
    await setAdultContent(db, on.id, true);
    const plain = await manga("Yotsuba", { volumes: 16, told: 15 });
    const adult = await manga("Adult", { volumes: 9, told: 8 });
    await db.execute(
      sql`UPDATE media_items SET adult = true WHERE id = ${adult.id}::uuid`,
    );
    for (const who of [suspended, banned]) await reading(who.id, plain.id);
    for (const who of [off, on]) await reading(who.id, adult.id);

    expect(await announceNewVolumes(db)).toMatchObject({
      series: 2,
      notifications: 1,
    });
    expect(await noticesOf(on.id)).toHaveLength(1);
    // Both are marked, so a lift or a change of the setting brings no old volume.
    expect(await toldOf(plain.id)).toBe(16);
    expect(await toldOf(adult.id)).toBe(9);
  });

  it("names the title in the language of the person", async () => {
    const person = await newUser({ locale: "en" });
    await endpoint(person.id);
    const title = await manga(
      "Ataque a los titanes",
      { volumes: 34, told: 33 },
      { es: "Ataque a los titanes", en: "Attack on Titan" },
    );
    await reading(person.id, title.id);

    await announceNewVolumes(db);

    expect((await queued())[0]?.payload).toMatchObject({
      locale: "en",
      volumes: [{ title: "Attack on Titan" }],
    });
  });
});
