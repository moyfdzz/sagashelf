import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  getProfileSectionPage,
  getProfileSections,
} from "../server/db/profile-library";
import {
  listViewableItems,
  listViewableLists,
  type ListViewing,
} from "../server/db/profile-lists";
import {
  customEntries,
  libraryEntries,
  listItems,
  lists,
} from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-196: a title a person made for themselves (type `custom`) never comes out of a query that
// shows titles to somebody else, even when the list or the entry holding it is shared.

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

const stranger: ListViewing = {
  relationship: "stranger",
  profileLevel: "public",
  viewerId: null,
};
const mine: ListViewing = {
  relationship: "owner",
  profileLevel: "public",
  viewerId: null,
};

/** An owner with a public list and a public library entry for a catalog title and a custom one. */
async function ownerWithOneCustomTitle() {
  const owner = await newUser();
  const catalog = await newMedia({ title: "Catalog title", type: "movie" });
  const custom = await newMedia({ title: "My private idea", type: "custom" });
  await db
    .insert(customEntries)
    .values({ mediaId: custom.id, ownerId: owner.id, kind: "movie" });

  const [list] = await db
    .insert(lists)
    .values({ ownerId: owner.id, title: "Shared", visibility: "public" })
    .returning();
  if (!list) throw new Error("The list was not created");
  await db.insert(listItems).values([
    { listId: list.id, mediaId: catalog.id, position: 0 },
    { listId: list.id, mediaId: custom.id, position: 1 },
  ]);

  await db.insert(libraryEntries).values([
    { userId: owner.id, mediaId: catalog.id, visibility: "public" },
    { userId: owner.id, mediaId: custom.id, visibility: "public" },
  ]);
  return { owner, catalog, custom, list };
}

describe("a custom title and the people who may see a shared list or entry", () => {
  it("is not in the titles of a shared list for another viewer", async () => {
    const { owner, list } = await ownerWithOneCustomTitle();

    const items = await listViewableItems(
      db,
      owner.id,
      list.id,
      stranger,
      "en",
    );

    expect(items.map((item) => item.title)).toEqual(["Catalog title"]);
  });

  it("is not counted in the number of titles of a list for another viewer", async () => {
    const { owner } = await ownerWithOneCustomTitle();

    const [row] = await listViewableLists(db, owner.id, stranger);

    expect(row?.items).toBe(1);
  });

  it("is counted in the number of titles of a list for the owner", async () => {
    const { owner } = await ownerWithOneCustomTitle();

    const [row] = await listViewableLists(db, owner.id, mine);

    expect(row?.items).toBe(2);
  });

  it("is in the titles of the list for the owner", async () => {
    const { owner, list } = await ownerWithOneCustomTitle();

    const items = await listViewableItems(db, owner.id, list.id, mine, "en");

    expect(items.map((item) => item.title)).toEqual([
      "Catalog title",
      "My private idea",
    ]);
  });

  it("is not in the sections of a profile for another viewer", async () => {
    const { owner } = await ownerWithOneCustomTitle();

    const sections = await getProfileSections(
      db,
      owner.id,
      "public",
      "stranger",
      null,
      "en",
    );

    expect(sections.planned.entries.map((entry) => entry.title)).toEqual([
      "Catalog title",
    ]);
    expect(sections.planned.total).toBe(1);
  });

  it("is not in a page of a section nor in its counts for another viewer", async () => {
    const { owner } = await ownerWithOneCustomTitle();

    const page = await getProfileSectionPage(
      db,
      owner.id,
      "public",
      "stranger",
      null,
      {
        status: "planned",
        type: null,
        page: 1,
        locale: "en",
      },
    );

    expect(page.entries.map((entry) => entry.title)).toEqual(["Catalog title"]);
    expect(page.counts.all).toBe(1);
  });

  it("is in the sections of the profile for the owner", async () => {
    const { owner } = await ownerWithOneCustomTitle();

    const sections = await getProfileSections(
      db,
      owner.id,
      "public",
      "owner",
      null,
      "en",
    );

    expect(sections.planned.entries.map((entry) => entry.title).sort()).toEqual(
      ["Catalog title", "My private idea"],
    );
  });
});

// SAG-19: the owner may suggest a custom title, and a moderator may approve it. Only then may
// others read its text, and only where a profile shows it (its sections and its lists).
describe("a custom title its owner suggested, and what a moderator decided", () => {
  const states = [
    { visibility: "private", moderationState: "pending", shown: false },
    { visibility: "private", moderationState: "approved", shown: false },
    { visibility: "private", moderationState: "rejected", shown: false },
    { visibility: "public", moderationState: "pending", shown: false },
    { visibility: "public", moderationState: "rejected", shown: false },
    { visibility: "public", moderationState: "approved", shown: true },
  ] as const;

  for (const { visibility, moderationState, shown } of states) {
    it(`is ${shown ? "" : "not "}shown to another viewer when ${visibility} and ${moderationState}`, async () => {
      const { owner, custom, list } = await ownerWithOneCustomTitle();
      await db
        .update(customEntries)
        .set({ visibility, moderationState })
        .where(eq(customEntries.mediaId, custom.id));

      const items = await listViewableItems(
        db,
        owner.id,
        list.id,
        stranger,
        "en",
      );
      const [listRow] = await listViewableLists(db, owner.id, stranger);
      const sections = await getProfileSections(
        db,
        owner.id,
        "public",
        "stranger",
        null,
        "en",
      );
      const page = await getProfileSectionPage(
        db,
        owner.id,
        "public",
        "stranger",
        null,
        { status: "planned", type: null, page: 1, locale: "en" },
      );

      const expected = shown
        ? ["Catalog title", "My private idea"]
        : ["Catalog title"];
      expect(items.map((item) => item.title)).toEqual(expected);
      expect(listRow?.items).toBe(expected.length);
      expect(
        sections.planned.entries.map((entry) => entry.title).sort(),
      ).toEqual(expected);
      expect(page.counts.all).toBe(expected.length);
    });
  }
});
