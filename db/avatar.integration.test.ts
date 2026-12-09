import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  applyAvatar,
  applyStoredPicture,
  avatarUploadsPerDay,
  claimAvatarUpload,
  clearStoredPicture,
  findPictureFiles,
} from "../server/db/avatar";
import { applyClerkOperation } from "../server/db/clerk-sync";
import { eraseAccount } from "../server/db/erase-user";
import { findHeaderFacts } from "../server/db/header-facts";
import { users } from "../server/db/schema";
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

async function rowOf(id: string) {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  return row;
}

describe("claimAvatarUpload", () => {
  it("allows five a day and refuses the sixth", async () => {
    const ana = await newUser();

    // Written by hand, so a change to the constant has to change this test too.
    expect(avatarUploadsPerDay).toBe(5);
    for (let count = 1; count <= 5; count += 1) {
      expect(await claimAvatarUpload(db, ana.id)).toBe("ok");
      expect((await rowOf(ana.id))?.avatarUploadsCount).toBe(count);
    }

    expect(await claimAvatarUpload(db, ana.id)).toBe("limit");
    expect((await rowOf(ana.id))?.avatarUploadsCount).toBe(5);
  });

  it("starts again on another day", async () => {
    const ana = await newUser();
    await db
      .update(users)
      .set({ avatarUploadsDay: "2026-01-01", avatarUploadsCount: 5 })
      .where(eq(users.id, ana.id));

    expect(await claimAvatarUpload(db, ana.id)).toBe("ok");
    expect((await rowOf(ana.id))?.avatarUploadsCount).toBe(1);
  });

  it("does not let requests sent together pass the limit", async () => {
    const ana = await newUser();

    const answers = await Promise.all(
      Array.from({ length: 12 }, () => claimAvatarUpload(db, ana.id)),
    );

    expect(answers.filter((answer) => answer === "ok")).toHaveLength(5);
    expect((await rowOf(ana.id))?.avatarUploadsCount).toBe(5);
  });

  it("counts each person apart", async () => {
    const ana = await newUser();
    const bob = await newUser();
    for (let count = 0; count < 5; count += 1) {
      await claimAvatarUpload(db, ana.id);
    }

    expect(await claimAvatarUpload(db, bob.id)).toBe("ok");
  });

  it("says gone for an erased account and for one that does not exist", async () => {
    const ana = await newUser();
    await eraseAccount(db, ana.clerkId);

    expect(await claimAvatarUpload(db, ana.id)).toBe("gone");
    expect(
      await claimAvatarUpload(db, "00000000-0000-0000-0000-000000000000"),
    ).toBe("gone");
  });
});

describe("applyAvatar", () => {
  const later = new Date(Date.now() + 60_000);

  it("writes the address and Clerk's time", async () => {
    const ana = await newUser();

    expect(
      await applyAvatar(db, ana.id, "https://img.clerk.com/new", true, later),
    ).toBe(true);

    const row = await rowOf(ana.id);
    expect(row?.avatarUrl).toBe("https://img.clerk.com/new");
    expect(row?.clerkUpdatedAt).toEqual(later);
  });

  it("changes nothing when a newer event was already applied", async () => {
    const ana = await newUser();
    await applyAvatar(db, ana.id, "https://img.clerk.com/newer", true, later);

    expect(
      await applyAvatar(
        db,
        ana.id,
        "https://img.clerk.com/older",
        true,
        new Date(later.getTime() - 1000),
      ),
    ).toBe(false);
    expect((await rowOf(ana.id))?.avatarUrl).toBe(
      "https://img.clerk.com/newer",
    );
  });

  it("writes whether it is the person's own picture", async () => {
    const ana = await newUser();

    await applyAvatar(db, ana.id, "https://img.clerk.com/made", false, later);

    expect((await rowOf(ana.id))?.hasOwnPicture).toBe(false);
  });

  it("touches only that person, and never an erased account", async () => {
    const ana = await newUser();
    const bob = await newUser();
    const bobBefore = (await rowOf(bob.id))?.avatarUrl;
    await eraseAccount(db, ana.clerkId);

    expect(
      await applyAvatar(db, ana.id, "https://img.clerk.com/new", true, later),
    ).toBe(false);
    expect((await rowOf(ana.id))?.avatarUrl).toBeNull();
    expect((await rowOf(bob.id))?.avatarUrl).toBe(bobBefore);
  });
});

describe("the picture elsewhere", () => {
  it("is in the one read of the header, only when it is HTTPS", async () => {
    const ana = await newUser();
    await db
      .update(users)
      .set({ avatarUrl: "https://img.clerk.com/ana" })
      .where(eq(users.id, ana.id));
    expect((await findHeaderFacts(db, ana.clerkId))?.avatarUrl).toBe(
      "https://img.clerk.com/ana",
    );

    await db
      .update(users)
      .set({ avatarUrl: "http://img.clerk.com/ana" })
      .where(eq(users.id, ana.id));
    expect((await findHeaderFacts(db, ana.clerkId))?.avatarUrl).toBeNull();
  });

  it("and the count of the day go with the account", async () => {
    const ana = await newUser();
    await claimAvatarUpload(db, ana.id);
    await applyAvatar(
      db,
      ana.id,
      "https://img.clerk.com/ana",
      true,
      new Date(Date.now() + 60_000),
    );

    await eraseAccount(db, ana.clerkId);

    const row = await rowOf(ana.id);
    expect(row?.avatarUrl).toBeNull();
    expect(row?.avatarUploadsDay).toBeNull();
    expect(row?.avatarUploadsCount).toBe(0);
    expect(row?.hasOwnPicture).toBe(false);
  });
});

describe("a picture uploaded to R2 (SAG-329)", () => {
  const keyA = "p/00000000-0000-4000-8000-00000000000a.jpg";
  const keyB = "p/00000000-0000-4000-8000-00000000000b.jpg";
  const urlA = `https://img.sagashelf.app/${keyA}`;
  const urlB = `https://img.sagashelf.app/${keyB}`;
  const google = "https://img.clerk.com/google";
  const later = new Date(Date.now() + 60_000);

  /** A person whose picture of Clerk is a generated image. */
  const withClerkImage = async () => {
    const ana = await newUser({
      avatarUrl: "https://img.clerk.com/generated",
      hasOwnPicture: false,
    });
    return ana;
  };

  /** An event of Clerk for the account, newer than anything written. */
  const userUpdated = (clerkId: string, username: string, at: Date) =>
    applyClerkOperation(db, `evt_${at.getTime()}_${clerkId}`, {
      kind: "upsert",
      user: {
        clerkId,
        username,
        displayName: null,
        avatarUrl: google,
        // Clerk's own image is a generated one: the picture of R2 must stay the person's.
        hasOwnPicture: false,
        emailCanonical: `${username}@example.test`,
        locale: "es",
        at,
      },
    });

  it("is shown, its name kept, and nothing replaced the first time", async () => {
    const ana = await withClerkImage();

    expect(await applyStoredPicture(db, ana.id, keyA, urlA)).toEqual({
      applied: true,
      replacedKey: null,
    });

    const row = await rowOf(ana.id);
    expect(row).toMatchObject({
      avatarUrl: urlA,
      pictureKey: keyA,
      hasOwnPicture: true,
    });
    expect(await findPictureFiles(db, ana.clerkId)).toEqual({
      pictureKey: keyA,
      hiddenUrl: null,
    });
  });

  it("gives back the name of the file it replaces", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);

    expect(await applyStoredPicture(db, ana.id, keyB, urlB)).toEqual({
      applied: true,
      replacedKey: keyA,
    });
    expect((await rowOf(ana.id))?.avatarUrl).toBe(urlB);
  });

  it("is not applied to an erased account, so the new file is the one to delete", async () => {
    const ana = await withClerkImage();
    await eraseAccount(db, ana.clerkId);

    expect(await applyStoredPicture(db, ana.id, keyA, urlA)).toEqual({
      applied: false,
      replacedKey: null,
    });
    expect((await rowOf(ana.id))?.pictureKey).toBeNull();
  });

  it("stays when Clerk sends an event, with its own picture or another name", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);
    await db
      .update(users)
      .set({ hasOwnPicture: true })
      .where(eq(users.id, ana.id));

    expect(await userUpdated(ana.clerkId, "ana_renamed", later)).toBe(
      "applied",
    );
    expect(
      await applyAvatar(
        db,
        ana.id,
        google,
        false,
        new Date(later.getTime() + 1),
      ),
    ).toBe(true);

    expect(await rowOf(ana.id)).toMatchObject({
      username: "ana_renamed",
      avatarUrl: urlA,
      pictureKey: keyA,
      hasOwnPicture: true,
    });
  });

  it("stays hidden when Clerk sends an event after a report of minors hid it", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);
    await db
      .update(users)
      .set({ avatarUrl: null, hiddenAvatarUrl: urlA })
      .where(eq(users.id, ana.id));

    await userUpdated(ana.clerkId, "ana_renamed", later);

    expect((await rowOf(ana.id))?.avatarUrl).toBeNull();
  });

  it("is taken away for the picture Clerk has, written as Clerk says", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);

    expect(
      await clearStoredPicture(db, ana.id, keyA, {
        avatarUrl: google,
        hasOwnPicture: true,
        updatedAt: later,
      }),
    ).toBe("delete");

    expect(await rowOf(ana.id)).toMatchObject({
      avatarUrl: google,
      pictureKey: null,
      hasOwnPicture: true,
      clerkUpdatedAt: later,
    });
    expect((await findPictureFiles(db, ana.clerkId)).pictureKey).toBeNull();
  });

  it("is not taken away when a newer upload replaced that file", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);
    await applyStoredPicture(db, ana.id, keyB, urlB);

    expect(
      await clearStoredPicture(db, ana.id, keyA, {
        avatarUrl: google,
        hasOwnPicture: true,
        updatedAt: later,
      }),
    ).toBeNull();
    expect((await rowOf(ana.id))?.avatarUrl).toBe(urlB);
  });

  it("is forgotten with the account", async () => {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);

    await eraseAccount(db, ana.clerkId);

    expect(await rowOf(ana.id)).toMatchObject({
      avatarUrl: null,
      pictureKey: null,
    });
  });

  it("is found only for the account asked", async () => {
    const ana = await withClerkImage();
    const bob = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);

    const none = { pictureKey: null, hiddenUrl: null };
    expect(await findPictureFiles(db, bob.clerkId)).toEqual(none);
    expect(await findPictureFiles(db, "user_nobody")).toEqual(none);
  });

  /** Ana's picture A, hidden by a report of minors (`createReport` does this). */
  async function hiddenByReport() {
    const ana = await withClerkImage();
    await applyStoredPicture(db, ana.id, keyA, urlA);
    await db
      .update(users)
      .set({ avatarUrl: null, hiddenAvatarUrl: urlA })
      .where(eq(users.id, ana.id));
    return ana;
  }

  it("keeps a hidden file when a new picture replaces it: the report decides", async () => {
    const ana = await hiddenByReport();

    expect(await applyStoredPicture(db, ana.id, keyB, urlB)).toEqual({
      applied: true,
      replacedKey: null,
    });
    expect(await findPictureFiles(db, ana.clerkId)).toEqual({
      pictureKey: keyB,
      hiddenUrl: urlA,
    });
  });

  it("keeps a hidden file when the person removes it", async () => {
    const ana = await hiddenByReport();

    expect(
      await clearStoredPicture(db, ana.id, keyA, {
        avatarUrl: google,
        hasOwnPicture: true,
        updatedAt: later,
      }),
    ).toBe("keep");
    expect(await rowOf(ana.id)).toMatchObject({
      avatarUrl: google,
      pictureKey: null,
      hiddenAvatarUrl: urlA,
    });
  });

  it("gives back the file replaced when the hidden one is another picture", async () => {
    const ana = await hiddenByReport();
    await applyStoredPicture(db, ana.id, keyB, urlB);

    expect(
      await applyStoredPicture(
        db,
        ana.id,
        "p/00000000-0000-4000-8000-00000000000c.jpg",
        "https://img.sagashelf.app/p/00000000-0000-4000-8000-00000000000c.jpg",
      ),
    ).toEqual({ applied: true, replacedKey: keyB });
  });
});
