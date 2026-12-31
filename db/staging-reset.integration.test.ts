import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { libraryEntries, users } from "../server/db/schema";
import {
  assertStagingTarget,
  databaseNameInUrl,
  resetStagingData,
  stagingDatabaseName,
} from "./staging-reset";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** The staging seed (SAG-268, ADR-065): who it refuses, and what a reset keeps. */

const { db, pool } = createTestDb();
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE users, media_items, sagas, outbox, processed_webhooks RESTART IDENTITY CASCADE`,
  );
});

describe("assertStagingTarget", () => {
  const ok = stagingDatabaseName;

  it("accepts only the staging name typed, in the URL and on the server", () => {
    expect(() =>
      assertStagingTarget({ typed: ok, inUrl: ok, connected: ok }),
    ).not.toThrow();
    expect(() => assertStagingTarget({ typed: ok, inUrl: ok })).not.toThrow();
  });

  it("refuses without the typed confirmation", () => {
    expect(() => assertStagingTarget({ typed: undefined, inUrl: ok })).toThrow(
      /Type the staging database name/,
    );
    expect(() => assertStagingTarget({ typed: "neondb", inUrl: ok })).toThrow(
      /Type the staging database name/,
    );
  });

  it("refuses a connection string to another database", () => {
    expect(() => assertStagingTarget({ typed: ok, inUrl: "neondb" })).toThrow(
      /DATABASE_URL does not name/,
    );
  });

  it("refuses when the server names another database", () => {
    expect(() =>
      assertStagingTarget({ typed: ok, inUrl: ok, connected: "neondb" }),
    ).toThrow(/the server says/);
  });

  it("reads only the database name from a connection string", () => {
    expect(
      databaseNameInUrl(
        "postgresql://someone:fake@ep-example.neon.tech/sagashelf_staging?sslmode=require",
      ),
    ).toBe("sagashelf_staging");
    expect(databaseNameInUrl("postgres://u@127.0.0.1:5432/neondb")).toBe(
      "neondb",
    );
  });

  it("refuses a string that does not parse without repeating it", () => {
    const pasted =
      '"postgresql://someone:fake-word@ep-example/sagashelf_staging';
    let message = "";
    try {
      databaseNameInUrl(pasted);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("DATABASE_URL is not a valid connection string");
    expect(message).not.toContain("fake-word");
  });
});

describe("resetStagingData", () => {
  async function seedUsers() {
    const rows = await db
      .select({ clerkId: users.clerkId })
      .from(users)
      .where(sql`starts_with(${users.clerkId}, 'seed_')`)
      .orderBy(users.clerkId);
    return rows.map((row) => row.clerkId);
  }

  it("keeps the people who signed up and replaces everything else", async () => {
    const tester = await newUser({ clerkId: "user_staging_tester" });
    const title = await newMedia();
    await db
      .insert(libraryEntries)
      .values({ userId: tester.id, mediaId: title.id, status: "planned" });

    await resetStagingData(db);
    const summary = await resetStagingData(db);

    expect(summary).toMatch(/^Seeded 3 users/);
    // The signed-up person keeps the same row, so their session still finds them.
    const kept = await db.select().from(users).where(eq(users.id, tester.id));
    expect(kept).toHaveLength(1);
    // Two resets in a row leave one copy of the synthetic people, not two.
    expect(await seedUsers()).toEqual(["seed_ana", "seed_bruno", "seed_carla"]);
    // Their library went with the old titles; the synthetic library has 5 entries.
    const entries = await db.select().from(libraryEntries);
    expect(entries.filter((e) => e.userId === tester.id)).toEqual([]);
    expect(entries).toHaveLength(5);
  });

  it("starts the counters of the people kept again", async () => {
    const tester = await newUser({
      clerkId: "user_staging_tester",
      avatarUploadsDay: "2026-11-22",
      avatarUploadsCount: 3,
      titleFetchesDay: "2026-11-22",
      titleFetchesCount: 40,
      importsDay: "2026-11-22",
      importsCount: 4,
      importBusyUntil: new Date("2026-11-22T10:00:00Z"),
      importServedAt: new Date("2026-11-22T10:00:00Z"),
      reviewsHourStart: new Date("2026-11-22T10:00:00Z"),
      reviewsHourCount: 5,
      reviewsImportedAt: new Date("2026-11-22T10:00:00Z"),
      usernameChangedAt: new Date("2026-11-22T10:00:00Z"),
    });

    await resetStagingData(db);

    const [row] = await db.select().from(users).where(eq(users.id, tester.id));
    expect({
      avatarUploadsDay: row?.avatarUploadsDay,
      avatarUploadsCount: row?.avatarUploadsCount,
      titleFetchesDay: row?.titleFetchesDay,
      titleFetchesCount: row?.titleFetchesCount,
      importsDay: row?.importsDay,
      importsCount: row?.importsCount,
      importBusyUntil: row?.importBusyUntil,
      importServedAt: row?.importServedAt,
      reviewsHourStart: row?.reviewsHourStart,
      reviewsHourCount: row?.reviewsHourCount,
      reviewsImportedAt: row?.reviewsImportedAt,
      usernameChangedAt: row?.usernameChangedAt,
    }).toEqual({
      avatarUploadsDay: null,
      avatarUploadsCount: 0,
      titleFetchesDay: null,
      titleFetchesCount: 0,
      importsDay: null,
      importsCount: 0,
      importBusyUntil: null,
      importServedAt: null,
      reviewsHourStart: null,
      reviewsHourCount: 0,
      reviewsImportedAt: null,
      usernameChangedAt: null,
    });
  });

  it("changes nothing when it fails halfway", async () => {
    const tester = await newUser({ clerkId: "user_staging_tester" });
    // A made-up person with a seed username makes the insert fail after the truncate.
    await newUser({ clerkId: "user_taken_name", username: "ana_demo" });
    const title = await newMedia();
    await db
      .insert(libraryEntries)
      .values({ userId: tester.id, mediaId: title.id, status: "planned" });

    await expect(resetStagingData(db)).rejects.toThrow();

    const entries = await db.select().from(libraryEntries);
    expect(entries).toHaveLength(1);
  });
});
