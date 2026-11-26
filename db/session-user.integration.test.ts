import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { users } from "../server/db/schema";
import { setAdultContent } from "../server/db/adult-setting";
import { findSessionUser } from "../server/db/session-user";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

describe("findSessionUser", () => {
  it("finds an active account by the Clerk id of the session", async () => {
    const ana = await newUser({ clerkId: "user_ana", role: "moderator" });

    expect(await findSessionUser(db, "user_ana")).toEqual({
      id: ana.id,
      clerkId: "user_ana",
      role: "moderator",
      adultContent: false,
      timeZone: null,
    });
  });

  it("carries the time zone of the profile, so a save knows which day it is (SAG-214)", async () => {
    await newUser({ clerkId: "user_ana", timeZone: "Europe/Madrid" });

    expect((await findSessionUser(db, "user_ana"))?.timeZone).toBe(
      "Europe/Madrid",
    );
  });

  it("marks a suspended or banned account as restricted", async () => {
    await newUser({ clerkId: "user_sus", moderationStatus: "suspended" });
    await newUser({ clerkId: "user_ban", moderationStatus: "banned" });

    expect((await findSessionUser(db, "user_sus"))?.restricted).toBe(true);
    expect((await findSessionUser(db, "user_ban"))?.restricted).toBe(true);
  });

  it("is null for an account that does not exist", async () => {
    expect(await findSessionUser(db, "user_nobody")).toBeNull();
  });

  it("is null for an erased account, which keeps its row and its Clerk id (SAG-166)", async () => {
    const gone = await newUser({ clerkId: "user_gone", role: "admin" });
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, gone.id));

    expect(await findSessionUser(db, "user_gone")).toBeNull();
  });
});

// SAG-70, ADR-058: the setting is the date the person confirmed their age and turned it on.
describe("setAdultContent", () => {
  const since = async (id: string) =>
    (
      await db
        .select({ at: users.adultContentAt })
        .from(users)
        .where(eq(users.id, id))
    )[0]?.at ?? null;

  it("turns it on with the date of the first time, keeps that date, and clears it when off", async () => {
    const ana = await newUser({ clerkId: "user_ana" });

    await setAdultContent(db, ana.id, true);
    const first = await since(ana.id);
    expect(first).toBeInstanceOf(Date);
    expect((await findSessionUser(db, "user_ana"))?.adultContent).toBe(true);

    await setAdultContent(db, ana.id, true);
    expect(await since(ana.id)).toEqual(first);

    await setAdultContent(db, ana.id, false);
    expect(await since(ana.id)).toBeNull();
    expect((await findSessionUser(db, "user_ana"))?.adultContent).toBe(false);
  });

  it("changes only the person it is given, and never an erased account", async () => {
    const ana = await newUser({ clerkId: "user_ana" });
    const ben = await newUser({ clerkId: "user_ben" });
    await db
      .update(users)
      .set({ deletedAt: sql`now()` })
      .where(eq(users.id, ben.id));

    await setAdultContent(db, ana.id, true);
    await setAdultContent(db, ben.id, true);

    expect(await since(ana.id)).toBeInstanceOf(Date);
    expect(await since(ben.id)).toBeNull();
  });
});
