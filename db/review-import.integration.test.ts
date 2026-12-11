import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { exportReviews } from "../server/account/export-reviews";
import { readFeed, setLike } from "../server/db/feed";
import {
  importReviews,
  judgeReviews,
  nextReviewImportAt,
  type ReviewRow,
} from "../server/db/review-import";
import { readReviews } from "../server/db/reviews";
import { parseReviewFile } from "../server/reviews/import-file";
import { runReviewImport } from "../server/reviews/import";
import { createTestDb } from "./test-database";
import { input, reviewFixtures, type Person } from "./review-fixtures";

// SAG-270 and ADR-063: importing reviews from a file, against the real Postgres. The expected
// tables are written by hand from the ADR.

const { db, pool } = createTestDb();
const { reset, person, follow, titleOf, review, count } = reviewFixtures(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(reset);

let ids = 0;
/** Gives the title a TMDB id, as a title we hold from TMDB has, and answers it. */
async function sourceOf(mediaId: string): Promise<string> {
  ids += 1;
  const id = String(9000 + ids);
  await db.execute(sql`
    INSERT INTO media_external_ids (media_id, provider, external_id)
    VALUES (${mediaId}::uuid, 'tmdb', ${id})`);
  return id;
}

/** One review of a file for the title with this TMDB id. */
async function rowFor(
  id: string,
  seed: string,
  options: Partial<ReviewRow> = {},
): Promise<ReviewRow> {
  const { body, fingerprint } = await input(seed);
  return {
    key: `tmdb:${id}`,
    provider: "tmdb",
    id,
    body,
    fingerprint,
    spoiler: false,
    visibility: "private",
    createdAt: "2024-03-01T10:00:00.000Z",
    updatedAt: "2024-03-02T10:00:00.000Z",
    ...options,
  };
}

const events = (ids: string[]) => ids.map(() => crypto.randomUUID());

async function importAll(who: Person, rows: ReviewRow[]) {
  return importReviews(db, who.id, rows, events(rows.map((row) => row.key)));
}

describe("importing reviews", () => {
  it("writes each review with the dates of the file and an imported event, and takes the day", async () => {
    const ana = await person();
    const media = await titleOf(ana);
    const id = await sourceOf(media);
    const eventId = crypto.randomUUID();

    const result = await importReviews(
      db,
      ana.id,
      [await rowFor(id, "one", { spoiler: true, visibility: "friends" })],
      [eventId],
    );

    expect(result).toEqual({
      status: "imported",
      imported: 1,
      judged: [{ key: `tmdb:${id}`, verdict: "ok" }],
    });
    const { rows } = await db.execute(sql`
      SELECT r.spoiler, r.visibility::text AS level, r.created_at, r.updated_at,
             a.id, a.type::text AS type, a.visibility::text AS event_level, a.payload,
             a.created_at AS event_at
      FROM reviews r JOIN activity a ON a.id = r.activity_id
      WHERE r.user_id = ${ana.id}::uuid AND r.media_id = ${media}::uuid`);
    expect(rows).toEqual([
      {
        spoiler: true,
        level: "friends",
        created_at: "2024-03-01 10:00:00+00",
        updated_at: "2024-03-02 10:00:00+00",
        id: eventId,
        type: "reviewed",
        event_level: "friends",
        payload: { imported: true },
        event_at: "2024-03-01 10:00:00+00",
      },
    ]);
    // The day is taken, and the hourly counter of new reviews is not (ADR-063).
    const { rows: user } = await db.execute(sql`
      SELECT reviews_imported_at IS NOT NULL AS taken, reviews_hour_count, reviews_hour_start
      FROM users WHERE id = ${ana.id}::uuid`);
    expect(user).toEqual([
      { taken: true, reviews_hour_count: 0, reviews_hour_start: null },
    ]);
    expect(await nextReviewImportAt(db, ana.id)).toBeInstanceOf(Date);
  });

  it("refuses, by reason, every review a written one would be refused, and writes none of them", async () => {
    const ana = await person();
    const bea = await person();
    const unknown = "777";
    const custom = await sourceOf(await titleOf(ana, { mediaType: "custom" }));
    const adultMedia = await titleOf(ana);
    await db.execute(
      sql`UPDATE media_items SET adult = true WHERE id = ${adultMedia}::uuid`,
    );
    const adult = await sourceOf(adultMedia);
    const planned = await sourceOf(await titleOf(ana, { status: "planned" }));
    const othersOnly = await sourceOf(await titleOf(bea));
    const reviewedMedia = await titleOf(ana);
    await review(ana, reviewedMedia);
    const reviewed = await sourceOf(reviewedMedia);
    const sameText = await sourceOf(await titleOf(ana));
    const twiceMedia = await titleOf(ana);
    const twiceA = await sourceOf(twiceMedia);
    const twiceB = await sourceOf(twiceMedia);
    const existing = await input(`${ana.username} ${reviewedMedia}`);

    const rows = [
      await rowFor(unknown, "unknown"),
      await rowFor(custom, "custom"),
      await rowFor(adult, "adult"),
      await rowFor(planned, "planned"),
      await rowFor(othersOnly, "others"),
      await rowFor(reviewed, "reviewed"),
      await rowFor(sameText, "same", {
        body: existing.body,
        fingerprint: existing.fingerprint,
      }),
      await rowFor(twiceA, "twice a"),
      await rowFor(twiceB, "twice b"),
    ];
    const expected = [
      [unknown, "not_found"],
      [custom, "not_found"],
      [adult, "not_found"],
      [planned, "not_started"],
      [othersOnly, "not_started"],
      [reviewed, "exists"],
      [sameText, "duplicate_text"],
      [twiceA, "ok"],
      [twiceB, "duplicate"],
    ].map(([id, verdict]) => ({ key: `tmdb:${id}`, verdict }));

    expect(await judgeReviews(db, ana.id, rows)).toEqual(expected);
    const result = await importAll(ana, rows);
    expect(result).toEqual({
      status: "imported",
      imported: 1,
      judged: expected,
    });
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM reviews WHERE user_id = ${ana.id}::uuid`,
      ),
    ).toBe(2);
  });

  it("takes the same text twice once, the first copy that may go in, never one refused for another reason", async () => {
    const ana = await person();
    const planned = await sourceOf(await titleOf(ana, { status: "planned" }));
    const first = await sourceOf(await titleOf(ana));
    const second = await sourceOf(await titleOf(ana));
    const same = await input("same text");
    const copy = { body: same.body, fingerprint: same.fingerprint };

    const rows = [
      await rowFor(planned, "a", copy),
      await rowFor(first, "b", copy),
      await rowFor(second, "c", copy),
    ];
    expect(await judgeReviews(db, ana.id, rows)).toEqual([
      { key: `tmdb:${planned}`, verdict: "not_started" },
      { key: `tmdb:${first}`, verdict: "ok" },
      { key: `tmdb:${second}`, verdict: "duplicate_text" },
    ]);
    expect(await importAll(ana, rows)).toMatchObject({ imported: 1 });
  });

  it("writes the rest of a file with a review from before the year 2000 (SAG-274)", async () => {
    const ana = await person();
    const oldest = await sourceOf(await titleOf(ana));
    const tooOld = await sourceOf(await titleOf(ana));
    const fileReview = async (id: string, createdAt: string) => ({
      title: createdAt,
      source: { provider: "tmdb", id },
      body: (await input(id)).body,
      createdAt,
    });
    const parsed = parseReviewFile(
      JSON.stringify({
        schemaVersion: 1,
        reviews: [
          await fileReview(oldest, "2000-01-01T00:00:00Z"),
          // The year 1 in its own zone, the year 0 in UTC.
          await fileReview(tooOld, "0001-01-01T00:00:00+05:00"),
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);

    const result = await runReviewImport(db, ana.id, parsed.value, true);

    expect(result).toEqual({
      status: "imported",
      imported: 1,
      skipped: [{ title: "0001-01-01T00:00:00+05:00", reason: "invalid" }],
    });
    const { rows } = await db.execute(sql`
      SELECT (created_at AT TIME ZONE 'UTC')::text AS created,
             (updated_at AT TIME ZONE 'UTC')::text AS updated
      FROM reviews`);
    expect(rows).toEqual([
      { created: "2000-01-01 00:00:00", updated: "2000-01-01 00:00:00" },
    ]);
    // The app reads the lowest time back as it was written, so the next export keeps it.
    expect((await exportReviews(db, ana.id))?.reviews).toMatchObject([
      { createdAt: "2000-01-01T00:00:00.000Z" },
    ]);
  });

  it("shows an adult title to a person who turned adult titles on", async () => {
    const ana = await person();
    await db.execute(
      sql`UPDATE users SET adult_content_at = now() WHERE id = ${ana.id}::uuid`,
    );
    const media = await titleOf(ana);
    await db.execute(
      sql`UPDATE media_items SET adult = true WHERE id = ${media}::uuid`,
    );
    const id = await sourceOf(media);

    expect(await judgeReviews(db, ana.id, [await rowFor(id, "adult")])).toEqual(
      [{ key: `tmdb:${id}`, verdict: "ok" }],
    );
  });

  it("allows one import a day, and a file that writes nothing does not take the day", async () => {
    const ana = await person();
    const first = await sourceOf(await titleOf(ana));
    const second = await sourceOf(await titleOf(ana));

    // Nothing of this file can go in: the day stays free.
    expect(
      await importAll(ana, [await rowFor("404", "missing")]),
    ).toMatchObject({
      status: "imported",
      imported: 0,
    });
    expect(await nextReviewImportAt(db, ana.id)).toBeNull();

    expect(await importAll(ana, [await rowFor(first, "first")])).toMatchObject({
      imported: 1,
    });
    expect(await importAll(ana, [await rowFor(second, "second")])).toEqual({
      status: "too_soon",
    });
    expect(await count(sql`SELECT count(*)::int AS n FROM reviews`)).toBe(1);

    // A day later it may import again.
    await db.execute(sql`
      UPDATE users SET reviews_imported_at = now() - interval '24 hours 1 minute'
      WHERE id = ${ana.id}::uuid`);
    expect(await nextReviewImportAt(db, ana.id)).toBeNull();
    expect(
      await importAll(ana, [await rowFor(second, "second")]),
    ).toMatchObject({
      imported: 1,
    });
  });

  it("never fills the feed, while the title page shows the review and others can like it", async () => {
    const ana = await person();
    const bea = await person();
    await follow(bea, ana);
    const written = await titleOf(ana);
    await review(ana, written);
    const importedMedia = await titleOf(ana);
    const id = await sourceOf(importedMedia);

    await importAll(ana, [
      await rowFor(id, "public", { visibility: "public" }),
    ]);

    for (const tab of ["following", "everyone"] as const) {
      for (const viewer of [ana, bea]) {
        const page = await readFeed(db, viewer.id, "es", tab, null);
        expect(
          page.events.map((event) => event.media.id),
          `${tab} of ${viewer.username}`,
        ).not.toContain(importedMedia);
      }
    }
    // The written one still shows, so the feed itself was read.
    const following = await readFeed(db, bea.id, "es", "following", null);
    expect(following.events.map((event) => event.media.id)).toContain(written);

    const page = await readReviews(db, bea.id, importedMedia, "recent", 1);
    expect(page.reviews.map((one) => one.author.username)).toEqual([
      ana.username,
    ]);
    const activityId = page.reviews[0]?.activityId;
    expect(activityId).toBeTruthy();
    expect(await setLike(db, bea.id, String(activityId), true)).toEqual({
      likes: 1,
    });
  });
});

describe("the reviews file", () => {
  it("carries the catalog id and leaves out a removed review, which the full copy keeps", async () => {
    const ana = await person();
    const kept = await titleOf(ana);
    const keptId = await sourceOf(kept);
    const removed = await titleOf(ana);
    await review(ana, kept);
    await review(ana, removed);
    await db.execute(
      sql`UPDATE reviews SET removed_at = now() WHERE media_id = ${removed}::uuid`,
    );

    const file = await exportReviews(db, ana.id);
    expect(file.schemaVersion).toBe(1);
    expect(file.kind).toBe("reviews");
    expect(
      file.reviews.map((one) => [one.title, one.source, one.removed]),
    ).toEqual([["Title 1", { provider: "tmdb", id: keptId }, false]]);

    const full = await exportAccount(db, ana.id);
    expect(full?.reviews.map((one) => [one.source, one.removed])).toEqual([
      [{ provider: "tmdb", id: keptId }, false],
      [null, true],
    ]);
  });

  it("writes a file with characters Postgres refuses, without them (SAG-191)", async () => {
    const ana = await person();
    const id = await sourceOf(await titleOf(ana));
    const { body } = await input("dirty");
    // A null character and half of a surrogate pair, which only a file edited by hand can carry.
    const dirty = "a\u0000b\uD800c";
    const parsed = parseReviewFile(
      JSON.stringify({
        schemaVersion: 1,
        reviews: [
          {
            title: dirty,
            source: { provider: "tmdb", id },
            body: `${body} ${dirty}`,
            createdAt: "2024-03-01T10:00:00Z",
          },
          { title: dirty },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);

    const result = await runReviewImport(db, ana.id, parsed.value, true);

    expect(result).toEqual({
      status: "imported",
      imported: 1,
      skipped: [{ title: "abc", reason: "no_source" }],
    });
    const { rows } = await db.execute(sql`SELECT body FROM reviews`);
    expect(rows).toEqual([{ body: `${body} abc` }]);
  });

  it("goes back in whole: export, delete, import", async () => {
    const ana = await person();
    const media = await titleOf(ana);
    await sourceOf(media);
    await review(ana, media, { visibility: "friends", spoiler: true });
    const before = await db.execute(
      sql`SELECT body, spoiler, visibility::text AS level, date_trunc('milliseconds', created_at) AS created_at FROM reviews`,
    );
    const text = JSON.stringify(await exportReviews(db, ana.id));
    await db.execute(sql`DELETE FROM reviews`);
    await db.execute(sql`DELETE FROM activity`);

    // The review was written with the clock of Postgres, ahead of Node's by a fraction of a
    // second: read now, its time could be "after the import" and be skipped as invalid.
    const parsed = parseReviewFile(text, new Date(Date.now() + 60_000));
    if (!parsed.ok) throw new Error(parsed.error);
    const result = await runReviewImport(db, ana.id, parsed.value, true);

    expect(result).toEqual({ status: "imported", imported: 1, skipped: [] });
    const after = await db.execute(
      sql`SELECT body, spoiler, visibility::text AS level, date_trunc('milliseconds', created_at) AS created_at FROM reviews`,
    );
    expect(after.rows).toEqual(before.rows);
  });
});
