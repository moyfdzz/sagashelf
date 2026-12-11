import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { eraseAccount } from "../server/db/erase-user";
import { confirmCase, recordPictureRemoved } from "../server/db/moderation";
import {
  prunePictureUploads,
  recordPictureUpload,
} from "../server/db/picture-uploads";
import { createReport, type NewReport } from "../server/db/reports";
import { auditLog, pictureUploads, reports, users } from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

/** The records of a confirmed case of minors are held for a year (SAG-330, ADR-086). */

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

const photo = "https://img.clerk.com/photo-one";
const newer = "https://img.clerk.com/photo-two";
const change = {
  avatarUrl: "https://img.clerk.com/generated",
  hasOwnPicture: false,
  updatedAt: new Date(Date.now() + 60_000),
};

async function withPicture(url: string = photo) {
  const person = await newUser();
  await db.update(users).set({ avatarUrl: url }).where(eq(users.id, person.id));
  return person;
}

const pictureReport = (
  reporterId: string,
  targetId: string,
  reason: NewReport["reason"] = "sexual_minors",
): NewReport => ({
  reporterId,
  targetId,
  kind: "picture",
  reason,
  details: null,
  pictureUrl: photo,
});

const upload = (userId: string) =>
  recordPictureUpload(db, {
    userId,
    sha256: "abc",
    result: "allowed",
    scores: null,
    ipAddress: null,
  });

/** The one report there is. */
async function onlyReport() {
  const [row] = await db.select().from(reports);
  if (!row) throw new Error("no report");
  return row;
}

/**
 * Each record of the person, as the database sees its hold: none, about a year from now, or
 * something else. Read by the database, whose clock is not Node's.
 */
async function holdsOf(userId: string) {
  const { rows } = await db.execute(sql`
    SELECT CASE
             WHEN held_until IS NULL THEN 'none'
             WHEN held_until BETWEEN now() + interval '364 days' AND now() + interval '366 days'
               THEN 'a year'
             ELSE 'other'
           END AS hold
    FROM picture_uploads WHERE user_id = ${userId}::uuid ORDER BY created_at, id
  `);
  return rows.map((row) => row.hold);
}

const actions = async () =>
  (await db.select().from(auditLog).orderBy(auditLog.action)).map(
    ({ action, targetId, metadata }) => ({ action, targetId, metadata }),
  );

const ageAll = () =>
  db.execute(
    sql`UPDATE picture_uploads SET created_at = now() - interval '91 days'`,
  );

describe("the prune job and a held record", () => {
  it("keeps an old record while it is held, and deletes it once the hold ends", async () => {
    const ana = await newUser();
    await upload(ana.id);
    await upload(ana.id);
    await ageAll();
    await db.execute(sql`
      UPDATE picture_uploads SET held_until = now() + interval '1 day'
      WHERE id = (SELECT min(id::text)::uuid FROM picture_uploads)
    `);

    expect(await prunePictureUploads(db)).toBe(1);
    expect(await db.select().from(pictureUploads)).toHaveLength(1);

    await db.execute(
      sql`UPDATE picture_uploads SET held_until = now() - interval '1 second'`,
    );
    expect(await prunePictureUploads(db)).toBe(1);
    expect(await db.select().from(pictureUploads)).toHaveLength(0);
  });
});

describe("removing a picture reported for minors", () => {
  it("holds every record of the account for a year and writes who did it", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    const cat = await newUser();
    await upload(bob.id);
    await upload(bob.id);
    await upload(cat.id);
    await createReport(db, pictureReport(ana.id, bob.id));

    expect(
      await recordPictureRemoved(
        db,
        admin.id,
        (await onlyReport()).id,
        change,
        null,
      ),
    ).toBe(true);

    expect(await holdsOf(bob.id)).toEqual(["a year", "a year"]);
    expect(await holdsOf(cat.id)).toEqual(["none"]);
    const report = await onlyReport();
    expect(await actions()).toEqual([
      expect.objectContaining({ action: "picture.removed", targetId: bob.id }),
      {
        action: "uploads.held",
        targetId: bob.id,
        metadata: expect.objectContaining({ reportId: report.id, uploads: 2 }),
      },
    ]);
  });

  it("holds them too when removed from the card of another report of the same picture", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const cat = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await createReport(db, pictureReport(cat.id, bob.id, "violent"));
    const [violent] = await db
      .select()
      .from(reports)
      .where(eq(reports.reason, "violent"));

    await recordPictureRemoved(db, admin.id, violent?.id ?? "", change, null);

    expect((await db.select().from(reports)).map((r) => r.status)).toEqual([
      "resolved",
      "resolved",
    ]);
    expect(await holdsOf(bob.id)).toEqual(["a year"]);
    expect(await actions()).toEqual([
      expect.objectContaining({ action: "picture.removed" }),
      expect.objectContaining({
        action: "uploads.held",
        metadata: expect.objectContaining({ reportId: violent?.id }),
      }),
    ]);
  });

  it("holds nothing for a picture removed for another reason", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id, "violent"));

    await recordPictureRemoved(
      db,
      admin.id,
      (await onlyReport()).id,
      change,
      null,
    );

    expect(await holdsOf(bob.id)).toEqual(["none"]);
    expect((await actions()).map(({ action }) => action)).toEqual([
      "picture.removed",
    ]);
  });
});

describe("confirmCase", () => {
  it("closes the report of an erased account and holds its records past the prune", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    const { id } = await onlyReport();

    expect(await confirmCase(db, admin.id, id)).toBe(true);

    expect(await onlyReport()).toMatchObject({
      status: "resolved",
      resolvedBy: admin.id,
    });
    expect(await holdsOf(bob.id)).toEqual(["a year"]);
    expect(await actions()).toEqual([
      {
        action: "report.confirmed",
        targetId: id,
        metadata: { kind: "picture", reason: "sexual_minors", reports: 1 },
      },
      {
        action: "uploads.held",
        targetId: bob.id,
        metadata: expect.objectContaining({ reportId: id, uploads: 1 }),
      },
    ]);
    await ageAll();
    expect(await prunePictureUploads(db)).toBe(0);
  });

  it("closes every open report of the picture, and a second click writes nothing", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const cat = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await createReport(db, pictureReport(cat.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    const [first, second] = await db
      .select()
      .from(reports)
      .orderBy(reports.createdAt, reports.id);

    expect(await confirmCase(db, admin.id, first?.id ?? "")).toBe(true);
    expect((await db.select().from(reports)).map((r) => r.status)).toEqual([
      "resolved",
      "resolved",
    ]);
    expect(await confirmCase(db, admin.id, second?.id ?? "")).toBe(false);
    expect(await confirmCase(db, admin.id, first?.id ?? "")).toBe(false);
    expect(
      (await actions()).map(({ action, metadata }) => [action, metadata]),
    ).toEqual([
      [
        "report.confirmed",
        { kind: "picture", reason: "sexual_minors", reports: 2 },
      ],
      ["uploads.held", expect.objectContaining({ uploads: 1 })],
    ]);
  });

  it("touches nothing from a closed report, nor a closed report from an open one", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const cat = await newUser();
    const dan = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await createReport(db, pictureReport(cat.id, bob.id));
    await createReport(db, pictureReport(dan.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    const [dismissed, cancelled, open] = await db
      .select()
      .from(reports)
      .orderBy(reports.createdAt, reports.id);
    await db
      .update(reports)
      .set({ status: "dismissed" })
      .where(eq(reports.id, dismissed?.id ?? ""));
    await db
      .update(reports)
      .set({ cancelledAt: new Date() })
      .where(eq(reports.id, cancelled?.id ?? ""));

    // A stale card of a closed report does not close the open one.
    expect(await confirmCase(db, admin.id, dismissed?.id ?? "")).toBe(false);
    expect(await confirmCase(db, admin.id, cancelled?.id ?? "")).toBe(false);
    expect(await holdsOf(bob.id)).toEqual(["none"]);

    // The open one closes itself only.
    expect(await confirmCase(db, admin.id, open?.id ?? "")).toBe(true);
    const statuses = await db
      .select({ status: reports.status, cancelledAt: reports.cancelledAt })
      .from(reports)
      .orderBy(reports.createdAt, reports.id);
    expect(statuses.map((r) => r.status)).toEqual([
      "dismissed",
      "open",
      "resolved",
    ]);
  });

  it("confirms a report of minors with no address, as the panel offers it", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    const { id } = await onlyReport();
    await db
      .update(reports)
      .set({ pictureUrl: null })
      .where(eq(reports.id, id));

    expect(await confirmCase(db, admin.id, id)).toBe(true);
    expect(await holdsOf(bob.id)).toEqual(["a year"]);
  });

  it("confirms a report whose person has another picture since", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await db
      .update(users)
      .set({ avatarUrl: newer, hiddenAvatarUrl: null })
      .where(eq(users.id, bob.id));

    expect(await confirmCase(db, admin.id, (await onlyReport()).id)).toBe(true);
    expect(await holdsOf(bob.id)).toEqual(["a year"]);
  });

  it("refuses a picture that can still be removed, and changes nothing", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    // The report hides the picture: it is still Bob's, so it is removed, not confirmed.
    await createReport(db, pictureReport(ana.id, bob.id));

    expect(await confirmCase(db, admin.id, (await onlyReport()).id)).toBe(
      false,
    );
    expect((await onlyReport()).status).toBe("open");
    expect(await holdsOf(bob.id)).toEqual(["none"]);
    expect(await actions()).toEqual([]);

    // Shown again by hand (the incident plan's way back), the report still open: still Bob's.
    await db
      .update(users)
      .set({ avatarUrl: photo, hiddenAvatarUrl: null })
      .where(eq(users.id, bob.id));
    expect(await confirmCase(db, admin.id, (await onlyReport()).id)).toBe(
      false,
    );
    expect(await holdsOf(bob.id)).toEqual(["none"]);
  });

  it("refuses a cancelled report", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    const { id } = await onlyReport();
    await db
      .update(reports)
      .set({ cancelledAt: new Date() })
      .where(eq(reports.id, id));

    expect(await confirmCase(db, admin.id, id)).toBe(false);
    expect(await holdsOf(bob.id)).toEqual(["none"]);
  });

  it("refuses a report for another reason, and one answered already", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id, "violent"));
    // Not an erasure, which would close the report itself (ADR-085): Bob has another picture.
    await db
      .update(users)
      .set({ avatarUrl: newer })
      .where(eq(users.id, bob.id));
    const { id } = await onlyReport();

    expect(await confirmCase(db, admin.id, id)).toBe(false);
    expect(await holdsOf(bob.id)).toEqual(["none"]);

    // The same report as one of minors, closed already.
    await db
      .update(reports)
      .set({ reason: "sexual_minors", status: "dismissed" })
      .where(eq(reports.id, id));
    expect(await confirmCase(db, admin.id, id)).toBe(false);
    expect(await holdsOf(bob.id)).toEqual(["none"]);
    expect(await actions()).toEqual([]);
  });

  it("makes a hold longer, never shorter", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await upload(bob.id);
    await upload(bob.id);
    await createReport(db, pictureReport(ana.id, bob.id));
    await eraseAccount(db, bob.clerkId);
    await db.execute(sql`
      UPDATE picture_uploads SET held_until = CASE
        WHEN id = (SELECT min(id::text)::uuid FROM picture_uploads)
          THEN now() + interval '2 years'
        ELSE now() + interval '1 day' END
    `);

    await confirmCase(db, admin.id, (await onlyReport()).id);

    expect(await holdsOf(bob.id)).toEqual(["other", "a year"]);
    const { rows } = await db.execute(sql`
      SELECT count(*)::int AS n FROM picture_uploads
      WHERE held_until > now() + interval '700 days'
    `);
    expect(rows[0]?.n).toBe(1);
  });
});
