import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { setAdultContent } from "../server/db/adult-setting";
import { announceNewEpisodes } from "../server/db/episode-alerts";
import { readFeed, setLike } from "../server/db/feed";
import { lookupTitles } from "../server/db/import";
import { addEntry, getEntry, listLibrary } from "../server/db/library";
import { addListItem, listItemsOf } from "../server/db/list-items";
import { listOwnLists } from "../server/db/lists";
import {
  findMediaByExternalId,
  getMediaDetail,
} from "../server/db/media-detail";
import {
  getProfileSectionPage,
  getProfileSections,
} from "../server/db/profile-library";
import {
  listViewableItems,
  listViewableLists,
} from "../server/db/profile-lists";
import { getGenreRecommendations } from "../server/db/recommendations";
import { readReviews, saveReview } from "../server/db/reviews";
import { mediaNextEpisode } from "../server/db/schema";
import { searchLocal } from "../server/db/search-local";
import { getSiteFavorites } from "../server/db/site-favorites";
import { getStats } from "../server/db/stats";
import { libraryQuerySchema } from "../server/library/schema";
import { input, reviewFixtures, type Person } from "./review-fixtures";
import { createTestDb } from "./test-database";

// SAG-70, ADR-058: a title its source rates as adult comes out of a query only for a person who
// turned adult material on, and what counts is always the setting of the person who looks. Each
// reader is asked by a visitor, by a person with the setting off and by one with it on.

const { db, pool } = createTestDb();
const { newMedia, reset, person, follow, entryOf, review, count } =
  reviewFixtures(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await reset();
});

async function turnOn(who: Person) {
  await db.execute(
    sql`UPDATE users SET adult_content_at = now() WHERE id = ${who.id}::uuid`,
  );
}

let sourceIds = 0;

/** A title of the catalog with a source id, as the providers save them. */
async function title(name: string, adult: boolean, genres: string[] = []) {
  const media = await newMedia({ type: "anime", title: name, adult, genres });
  sourceIds += 1;
  await db.execute(sql`
    INSERT INTO media_external_ids (media_id, provider, external_id)
    VALUES (${media.id}::uuid, 'tmdb', ${`tv/${sourceIds}`})`);
  return { id: media.id, source: `tv/${sourceIds}` };
}

/**
 * An owner with a public profile who holds a title that is for everybody and an adult one, both
 * public, in their library, in a public list and with a review each; a follower with adult material
 * off and one with it on.
 */
async function world() {
  const owner = await person();
  const off = await person();
  const on = await person();
  await turnOn(on);
  // The owner turns it on to write the review of the adult title, then off again.
  await turnOn(owner);
  const plain = await title("Plain story", false, ["action"]);
  const adult = await title("Adult story", true, ["action"]);
  for (const one of [plain, adult]) await entryOf(owner, one.id);
  const { rows } = await db.execute(sql`
    INSERT INTO lists (owner_id, title, visibility) VALUES (${owner.id}::uuid, 'Shared', 'public')
    RETURNING id`);
  const listId = String(rows[0]?.id);
  await db.execute(sql`
    INSERT INTO list_items (list_id, media_id, position)
    VALUES (${listId}::uuid, ${plain.id}::uuid, 0), (${listId}::uuid, ${adult.id}::uuid, 1)`);
  await review(owner, plain.id);
  await review(owner, adult.id);
  await db.execute(
    sql`UPDATE users SET adult_content_at = NULL WHERE id = ${owner.id}::uuid`,
  );
  await follow(off, owner);
  await follow(on, owner);
  return { owner, off, on, plain, adult, listId };
}

const titlesOfSections = (
  sections: Awaited<ReturnType<typeof getProfileSections>>,
) => sections.completed.entries.map((entry) => entry.title).sort();

describe("an adult title and who may see it (SAG-70)", () => {
  it("has a page only for a person who turned it on", async () => {
    const { off, on, plain, adult } = await world();

    expect(await getMediaDetail(db, adult.id, null)).toBeNull();
    expect(await getMediaDetail(db, adult.id, off.id)).toBeNull();
    expect((await getMediaDetail(db, adult.id, on.id))?.title).toBe(
      "Adult story",
    );
    expect((await getMediaDetail(db, plain.id, null))?.title).toBe(
      "Plain story",
    );
  });

  it("is found by its source id, and shown only to a person who turned it on", async () => {
    const { off, on, adult } = await world();

    // Found, so nobody asks the provider again, but shown only to who turned it on.
    const shownTo = async (viewerId: string | null) =>
      (await findMediaByExternalId(db, "tmdb", adult.source, viewerId))?.shown;
    expect(await shownTo(null)).toBe(false);
    expect(await shownTo(off.id)).toBe(false);
    expect(await shownTo(on.id)).toBe(true);
    expect(
      (await findMediaByExternalId(db, "tmdb", adult.source, off.id))?.id,
    ).toBe(adult.id);
  });

  it("comes out of the local search only for a person who searches with it on", async () => {
    const { off, on } = await world();
    const titlesFor = async (viewerId: string | null) =>
      (await searchLocal(db, "story", undefined, "en", { viewerId }))
        .map((hit) => hit.title)
        .sort();

    expect(await titlesFor(null)).toEqual(["Plain story"]);
    expect(await titlesFor(off.id)).toEqual(["Plain story"]);
    expect(await titlesFor(on.id)).toEqual(["Adult story", "Plain story"]);
  });

  it("follows the setting as setAdultContent changes it, and comes back after off and on", async () => {
    const { off } = await world();
    const titlesFor = async () =>
      (await searchLocal(db, "story", undefined, "en", { viewerId: off.id }))
        .map((hit) => hit.title)
        .sort();

    await setAdultContent(db, off.id, true);
    expect(await titlesFor()).toEqual(["Adult story", "Plain story"]);
    await setAdultContent(db, off.id, false);
    expect(await titlesFor()).toEqual(["Plain story"]);
  });

  it("is in the sections of a profile only for a viewer who turned it on, the owner included", async () => {
    const { owner, off, on } = await world();
    const sectionsFor = (viewerId: string | null, relationship: "stranger") =>
      getProfileSections(db, owner.id, "public", relationship, viewerId, "en");

    expect(titlesOfSections(await sectionsFor(null, "stranger"))).toEqual([
      "Plain story",
    ]);
    expect(titlesOfSections(await sectionsFor(off.id, "stranger"))).toEqual([
      "Plain story",
    ]);
    expect(titlesOfSections(await sectionsFor(on.id, "stranger"))).toEqual([
      "Adult story",
      "Plain story",
    ]);
    // The owner has it off: their own adult title is hidden from them too, not deleted.
    const own = await getProfileSections(
      db,
      owner.id,
      "public",
      "owner",
      owner.id,
      "en",
    );
    expect(titlesOfSections(own)).toEqual(["Plain story"]);
    expect(own.completed.total).toBe(1);
  });

  it("is in a page of a section, and in its counts, only for a viewer who turned it on", async () => {
    const { owner, off, on } = await world();
    const pageFor = (viewerId: string | null) =>
      getProfileSectionPage(db, owner.id, "public", "stranger", viewerId, {
        status: "completed",
        type: null,
        page: 1,
        locale: "en",
      });

    expect((await pageFor(off.id)).entries.map((e) => e.title)).toEqual([
      "Plain story",
    ]);
    expect((await pageFor(on.id)).entries).toHaveLength(2);
  });

  it("is in a shared list, and in its count, only for a viewer who turned it on", async () => {
    const { owner, off, on, listId } = await world();
    const viewing = (viewerId: string | null) => ({
      relationship: "stranger" as const,
      profileLevel: "public" as const,
      viewerId,
    });

    expect(
      (
        await listViewableItems(db, owner.id, listId, viewing(off.id), "en")
      ).map((item) => item.title),
    ).toEqual(["Plain story"]);
    expect(
      (await listViewableLists(db, owner.id, viewing(null)))[0]?.items,
    ).toBe(1);
    expect(
      await listViewableItems(db, owner.id, listId, viewing(on.id), "en"),
    ).toHaveLength(2);
    expect(
      (await listViewableLists(db, owner.id, viewing(on.id)))[0]?.items,
    ).toBe(2);
  });

  it("is in the feed and its reviews are read and liked only by a person who turned it on", async () => {
    const { owner, off, on, adult } = await world();
    const reviewedTitles = async (viewer: Person) =>
      (await readFeed(db, viewer.id, "en", "following", null)).events
        .filter((event) => event.type === "reviewed")
        .map((event) => event.media.title)
        .sort();
    const authors = async (viewerId: string | null) =>
      (await readReviews(db, viewerId, adult.id, "recent", 1)).reviews.map(
        (one) => one.author.username,
      );

    expect(await reviewedTitles(off)).toEqual(["Plain story"]);
    expect(await reviewedTitles(on)).toEqual(["Adult story", "Plain story"]);
    expect(await authors(null)).toEqual([]);
    expect(await authors(off.id)).toEqual([]);
    expect(await authors(on.id)).toEqual([owner.username]);

    const eventId = String(
      (
        await db.execute(
          sql`SELECT activity_id FROM reviews WHERE media_id = ${adult.id}::uuid`,
        )
      ).rows[0]?.activity_id,
    );
    expect(await setLike(db, off.id, eventId, true)).toBeNull();
    expect(await setLike(db, on.id, eventId, true)).toEqual({ likes: 1 });
  });

  it("cannot get a new review from a person who has it off", async () => {
    const { off } = await world();
    const other = await title("Another adult story", true);
    await entryOf(off, other.id);

    expect(
      await saveReview(db, off.id, other.id, await input("off"), randomUUID()),
    ).toBe("not_started");
  });

  it("is hidden from the library, the lists and the numbers of a person who has it off, and comes back when they turn it on", async () => {
    const { owner, adult, plain, listId } = await world();
    const libraryTitles = async () =>
      (
        await listLibrary(db, owner.id, libraryQuerySchema.parse({}), "en")
      ).sections
        .flatMap((section) => section.rows)
        .map((entry) => entry.title)
        .sort();

    expect(await getEntry(db, owner.id, adult.id, "en")).toBeNull();
    expect(await libraryTitles()).toEqual(["Plain story"]);
    expect(
      (await listItemsOf(db, owner.id, listId, "en")).map((item) => item.title),
    ).toEqual(["Plain story"]);
    expect((await getStats(db, owner.id, "en")).entries).toBe(1);
    expect((await listOwnLists(db, owner.id))[0]?.items).toBe(1);
    // Nothing was deleted.
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM library_entries WHERE user_id = ${owner.id}::uuid`,
      ),
    ).toBe(2);

    await turnOn(owner);
    expect((await getEntry(db, owner.id, adult.id, "en"))?.mediaId).toBe(
      adult.id,
    );
    expect(await libraryTitles()).toEqual(["Adult story", "Plain story"]);
    expect(await listItemsOf(db, owner.id, listId, "en")).toHaveLength(2);
    expect((await getStats(db, owner.id, "en")).entries).toBe(2);
    expect((await listOwnLists(db, owner.id))[0]?.items).toBe(2);
    expect((await getEntry(db, owner.id, plain.id, "en"))?.mediaId).toBe(
      plain.id,
    );
  });

  it("cannot be added to the library or a list of a person who has it off", async () => {
    const { off } = await world();
    const other = await title("Another adult story", true);
    const { rows } = await db.execute(sql`
      INSERT INTO lists (owner_id, title, visibility) VALUES (${off.id}::uuid, 'Mine', 'private')
      RETURNING id`);
    const listId = String(rows[0]?.id);

    expect(await addEntry(db, off.id, other.id)).toBe(false);
    expect(await addListItem(db, off.id, listId, other.id)).toBe("not_found");
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM list_items WHERE list_id = ${listId}::uuid`,
      ),
    ).toBe(0);
  });

  it("is matched by the import of a person who has it off, so their own file is not lost", async () => {
    const { off, on, adult } = await world();

    // Matched for both, so a restored file never asks the provider for a title we hold; the entry
    // it writes stays hidden from the library while the setting is off.
    for (const who of [off, on]) {
      const found = await lookupTitles(db, who.id, [
        { provider: "tmdb", id: adult.source },
      ]);
      expect(found.get(`tmdb:${adult.source}`)?.mediaId).toBe(adult.id);
    }
  });

  it("is not recommended to a person who has it off", async () => {
    const { off, on } = await world();
    // Both like action, from a title they finished and rated.
    const seen = await title("Seen action", false, ["action"]);
    for (const who of [off, on]) {
      await entryOf(who, seen.id, { score: 10 });
    }
    const recommended = async (who: Person) =>
      (await getGenreRecommendations(db, who.id, "en")).items
        .map((item) => item.title)
        .sort();

    expect(await recommended(off)).toEqual(["Plain story"]);
    expect(await recommended(on)).toEqual(["Adult story", "Plain story"]);
  });

  it("does not shape the taste of a person who has it off", async () => {
    const off = await person();
    // The only title this person rated is an adult comedy, hidden while they have it off.
    const seen = await title("Seen adult comedy", true, ["comedy"]);
    await entryOf(off, seen.id, { score: 10 });
    await title("A comedy", false, ["comedy"]);
    const recommended = async () =>
      (await getGenreRecommendations(db, off.id, "en")).items.map(
        (item) => item.title,
      );

    expect(await recommended()).toEqual([]);
    await turnOn(off);
    expect(await recommended()).toEqual(["A comedy"]);
  });

  it("is never among the favorites of the site, which are the same for everybody", async () => {
    // Three people with a public profile finished and rated the adult title.
    const adult = await title("Adult story", true);
    for (let i = 0; i < 3; i += 1) {
      const fan = await person();
      await turnOn(fan);
      await entryOf(fan, adult.id, { score: 10 });
    }

    const favorites = await getSiteFavorites(
      db,
      "anime",
      { from: "2000-01-01", to: "2100-01-01" },
      "en",
    );

    expect(JSON.stringify(favorites)).not.toContain("Adult story");
  });

  it("sends no alert of a new episode to a person who has it off", async () => {
    const now = new Date("2026-11-10T12:00:00Z");
    const off = await person();
    const on = await person();
    await turnOn(on);
    const show = await newMedia({
      type: "series",
      title: "Adult series",
      adult: true,
    });
    await db.insert(mediaNextEpisode).values({
      mediaId: show.id,
      tvmazeId: 1,
      showStatus: "Running",
      airDate: "2026-11-10",
      airStamp: new Date(now.getTime() - 2 * 60 * 60 * 1000),
      season: 1,
      number: 1,
      nextCheckAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    for (const who of [off, on]) {
      await entryOf(who, show.id, { status: "in_progress" });
    }

    await announceNewEpisodes(db, now);

    const told = await db.execute(
      sql`SELECT user_id FROM notifications WHERE type = 'episode.aired'`,
    );
    expect(told.rows.map((row) => String(row.user_id))).toEqual([on.id]);
  });
});
