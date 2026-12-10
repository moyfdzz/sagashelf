import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { exportAccount } from "../server/account/export";
import { eraseAccount } from "../server/db/erase-user";
import { dismissReport } from "../server/db/moderation";
import {
  prunePictureUploads,
  recordPictureUpload,
  sha256Hex,
} from "../server/db/picture-uploads";
import {
  cancelReport,
  createReport,
  dailyReportCap,
  findMyReports,
  type NewReport,
} from "../server/db/reports";
import {
  notifications,
  pictureUploads,
  reports,
  users,
} from "../server/db/schema";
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

const photo = "https://img.clerk.com/photo-one";

async function withPicture(url: string | null = photo) {
  const person = await newUser();
  await db.update(users).set({ avatarUrl: url }).where(eq(users.id, person.id));
  return person;
}

const pictureReport = (
  reporterId: string,
  targetId: string,
  fields: Partial<NewReport> = {},
): NewReport => ({
  reporterId,
  targetId,
  kind: "picture",
  reason: "violent",
  details: null,
  pictureUrl: photo,
  ...fields,
});

const userReport = (reporterId: string, targetId: string): NewReport => ({
  reporterId,
  targetId,
  kind: "user",
  reason: "spam",
  details: null,
  pictureUrl: null,
});

const avatarOf = async (id: string) =>
  (await db.select().from(users).where(eq(users.id, id)))[0]?.avatarUrl;

describe("createReport", () => {
  it("records what was said, with the picture at that moment", async () => {
    const ana = await newUser();
    const bob = await withPicture();

    expect(
      await createReport(
        db,
        pictureReport(ana.id, bob.id, { details: "look at it" }),
      ),
    ).toBe("reported");

    const [row] = await db.select().from(reports);
    expect(row).toMatchObject({
      reporterId: ana.id,
      targetType: "picture",
      targetId: bob.id,
      reason: "violent",
      details: "look at it",
      pictureUrl: photo,
      status: "open",
      cancelledAt: null,
    });
  });

  it("says duplicate for the same thing twice, and writes one row", async () => {
    const ana = await newUser();
    const bob = await withPicture();

    await createReport(db, userReport(ana.id, bob.id));
    expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
      "duplicate",
    );
    await createReport(db, pictureReport(ana.id, bob.id));
    expect(await createReport(db, pictureReport(ana.id, bob.id))).toBe(
      "duplicate",
    );

    expect(await db.select().from(reports)).toHaveLength(2);
  });

  it("keeps a picture and the person apart, and each picture apart", async () => {
    const ana = await newUser();
    const bob = await withPicture();

    expect(await createReport(db, pictureReport(ana.id, bob.id))).toBe(
      "reported",
    );
    expect(await createReport(db, userReport(ana.id, bob.id))).toBe("reported");
    expect(
      await createReport(
        db,
        pictureReport(ana.id, bob.id, {
          pictureUrl: "https://img.clerk.com/photo-two",
        }),
      ),
    ).toBe("reported");
  });

  it("lets two people report the same thing", async () => {
    const bob = await withPicture();
    const ana = await newUser();
    const carl = await newUser();

    expect(await createReport(db, userReport(ana.id, bob.id))).toBe("reported");
    expect(await createReport(db, userReport(carl.id, bob.id))).toBe(
      "reported",
    );
  });

  it("allows 20 a day and refuses the next", async () => {
    const ana = await newUser();
    expect(dailyReportCap).toBe(20);
    const targets = await Promise.all(
      Array.from({ length: 21 }, () => newUser()),
    );

    for (const target of targets.slice(0, 20)) {
      expect(await createReport(db, userReport(ana.id, target.id))).toBe(
        "reported",
      );
    }
    expect(
      await createReport(db, userReport(ana.id, targets[20]?.id ?? "")),
    ).toBe("limit");
    expect(await db.select().from(reports)).toHaveLength(20);
  });

  it("does not count a report older than a day against the limit", async () => {
    const ana = await newUser();
    const targets = await Promise.all(
      Array.from({ length: 21 }, () => newUser()),
    );
    for (const target of targets.slice(0, 20)) {
      await createReport(db, userReport(ana.id, target.id));
    }
    await db.execute(
      sql`UPDATE reports SET created_at = now() - interval '25 hours'`,
    );

    expect(
      await createReport(db, userReport(ana.id, targets[20]?.id ?? "")),
    ).toBe("reported");
  });
});

describe("the picture of a report of minors", () => {
  const minors = (reporterId: string, targetId: string) =>
    pictureReport(reporterId, targetId, { reason: "sexual_minors" });

  it("stops being shown at once, and the report keeps its address", async () => {
    const ana = await newUser();
    const bob = await withPicture();

    await createReport(db, minors(ana.id, bob.id));

    expect(await avatarOf(bob.id)).toBeNull();
    const [row] = await db.select().from(reports);
    expect(row?.pictureUrl).toBe(photo);
  });

  it.each(["sexual_content", "other_person", "violent", "other"] as const)(
    "stays for the reason %s",
    async (reason) => {
      const ana = await newUser();
      const bob = await withPicture();

      await createReport(db, pictureReport(ana.id, bob.id, { reason }));

      expect(await avatarOf(bob.id)).toBe(photo);
    },
  );

  it("only touches the person reported", async () => {
    const ana = await withPicture("https://img.clerk.com/ana");
    const bob = await withPicture();

    await createReport(db, minors(ana.id, bob.id));

    expect(await avatarOf(ana.id)).toBe("https://img.clerk.com/ana");
  });

  it("does not hide a newer picture than the one reported", async () => {
    const ana = await newUser();
    const bob = await withPicture("https://img.clerk.com/newer");

    await createReport(db, minors(ana.id, bob.id));

    expect(await avatarOf(bob.id)).toBe("https://img.clerk.com/newer");
  });

  it("does not hide anything past the limit of the day", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    const others = await Promise.all(
      Array.from({ length: 20 }, () => newUser()),
    );
    for (const other of others) {
      await createReport(db, userReport(ana.id, other.id));
    }

    expect(await createReport(db, minors(ana.id, bob.id))).toBe("limit");
    expect(await avatarOf(bob.id)).toBe(photo);
  });

  it("stays hidden after cancelling is refused", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, minors(ana.id, bob.id));
    const [row] = await db.select().from(reports);

    expect(await cancelReport(db, ana.id, row?.id ?? "")).toBe(false);

    expect(await avatarOf(bob.id)).toBeNull();
    const [after] = await db.select().from(reports);
    expect(after?.cancelledAt).toBeNull();
  });
});

describe("the alert of a report", () => {
  it("reaches each active administrator, with no image and no reporter", async () => {
    const admin = await newUser({ role: "admin" });
    const otherAdmin = await newUser({ role: "admin" });
    const gone = await newUser({ role: "admin" });
    await eraseAccount(db, gone.clerkId);
    const ana = await newUser();
    const bob = await withPicture();

    await createReport(db, pictureReport(ana.id, bob.id));

    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.userId).sort()).toEqual(
      [admin.id, otherAdmin.id].sort(),
    );
    const [username] = (
      await db.select().from(users).where(eq(users.id, bob.id))
    ).map((row) => row.username);
    expect(rows[0]?.type).toBe("report.created");
    expect(rows[0]?.payload).toEqual({
      kind: "picture",
      reason: "violent",
      username,
      // The id of the person reported, so an erasure finds the alert even after a rename (SAG-177).
      targetId: bob.id,
    });
    expect(JSON.stringify(rows[0]?.payload)).not.toContain(photo);
    expect(JSON.stringify(rows[0]?.payload)).not.toContain(ana.id);
  });

  it("does not go out again for a duplicate, nor to anybody else", async () => {
    await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();

    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, userReport(ana.id, bob.id));

    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it("works with no administrator at all", async () => {
    const ana = await newUser();
    const bob = await withPicture();

    expect(await createReport(db, userReport(ana.id, bob.id))).toBe("reported");
  });
});

describe("the alerts of reports and an erasure (SAG-177)", () => {
  async function alerts() {
    return (await db.select().from(notifications)).map((row) =>
      JSON.stringify(row.payload),
    );
  }

  it("leaves no alert of any administrator that names the erased person", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await newUser({ username: "bob_reported" });
    const cat = await newUser({ username: "cat_reported" });
    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, userReport(ana.id, cat.id));

    await eraseAccount(db, bob.clerkId);

    const left = await alerts();
    expect(left).toHaveLength(1);
    expect(left[0]).toContain("cat_reported");
    expect(left.join("")).not.toContain("bob_reported");
    expect(await db.select().from(notifications)).toEqual([
      expect.objectContaining({ userId: admin.id }),
    ]);
  });

  it("also removes an alert written before the id was stored, found by the username", async () => {
    const admin = await newUser({ role: "admin" });
    const bob = await newUser({ username: "bob_reported" });
    const cat = await newUser({ username: "cat_reported" });
    for (const username of ["bob_reported", "cat_reported"]) {
      await db.insert(notifications).values({
        userId: admin.id,
        type: "report.created",
        payload: { kind: "user", reason: "spam", username },
        dedupeKey: `report:old:${username}`,
      });
    }

    await eraseAccount(db, bob.clerkId);

    const left = await alerts();
    expect(left).toHaveLength(1);
    expect(left[0]).toContain("cat_reported");
    expect(cat.id).not.toBe(bob.id);
  });

  it("does not delete an alert that has the id of somebody else, whatever its username says", async () => {
    const admin = await newUser({ role: "admin" });
    const bob = await newUser({ username: "bob_reported" });
    const cat = await newUser({ username: "cat_reported" });
    await db.insert(notifications).values({
      userId: admin.id,
      type: "report.created",
      payload: {
        kind: "user",
        reason: "spam",
        username: "bob_reported",
        targetId: cat.id,
      },
      dedupeKey: "report:other-target",
    });

    await eraseAccount(db, bob.clerkId);

    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it("does not put the alerts in the data export of somebody who lost the role", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await newUser({ username: "bob_reported" });
    await createReport(db, userReport(ana.id, bob.id));
    expect(
      JSON.stringify((await exportAccount(db, admin.id))?.notifications),
    ).toContain("bob_reported");

    await db.update(users).set({ role: "user" }).where(eq(users.id, admin.id));

    expect(
      JSON.stringify((await exportAccount(db, admin.id))?.notifications),
    ).not.toContain("bob_reported");
  });

  it("keeps the alert of an erased person's own other notifications untouched", async () => {
    const admin = await newUser({ role: "admin" });
    const bob = await newUser({ username: "bob_reported" });
    await db.insert(notifications).values({
      userId: admin.id,
      type: "episode.aired",
      payload: { title: "bob_reported is a title here" },
      dedupeKey: "episode:keep",
    });

    await eraseAccount(db, bob.clerkId);

    expect(await db.select().from(notifications)).toHaveLength(1);
  });
});

describe("cancelReport", () => {
  async function reported() {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    const [row] = await db.select().from(reports);
    return { ana, bob, id: row?.id ?? "" };
  }

  it("marks the report and keeps the row", async () => {
    const { ana, id } = await reported();

    expect(await cancelReport(db, ana.id, id)).toBe(true);

    const rows = await db.select().from(reports);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cancelledAt).toBeInstanceOf(Date);
  });

  it("lets the person report again, which is how a report is corrected", async () => {
    const { ana, bob, id } = await reported();
    await cancelReport(db, ana.id, id);

    expect(await createReport(db, userReport(ana.id, bob.id))).toBe("reported");

    expect(await db.select().from(reports)).toHaveLength(2);
  });

  it("refuses somebody else's report", async () => {
    const { id } = await reported();
    const carl = await newUser();

    expect(await cancelReport(db, carl.id, id)).toBe(false);

    const [row] = await db.select().from(reports);
    expect(row?.cancelledAt).toBeNull();
  });

  it.each(["reviewing", "resolved", "dismissed"] as const)(
    "refuses a report that is %s",
    async (status) => {
      const { ana, id } = await reported();
      await db.update(reports).set({ status }).where(eq(reports.id, id));

      expect(await cancelReport(db, ana.id, id)).toBe(false);
    },
  );

  it("refuses to cancel twice", async () => {
    const { ana, id } = await reported();
    await cancelReport(db, ana.id, id);

    expect(await cancelReport(db, ana.id, id)).toBe(false);
  });
});

describe("reporting again after an answer (SAG-147, ADR-043)", () => {
  async function answered(status: "resolved" | "dismissed" | "reviewing") {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, pictureReport(ana.id, bob.id));
    await db.update(reports).set({ status });
    return { ana, bob };
  }

  it.each(["resolved", "dismissed"] as const)(
    "lets the same person report the same user and picture again once it was %s",
    async (status) => {
      const { ana, bob } = await answered(status);

      expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
        "reported",
      );
      expect(await createReport(db, pictureReport(ana.id, bob.id))).toBe(
        "reported",
      );

      // The old rows stay as the record of what was said.
      const rows = await db.select().from(reports);
      expect(rows).toHaveLength(4);
      expect(rows.filter((row) => row.status === status)).toHaveLength(2);
      expect(rows.filter((row) => row.status === "open")).toHaveLength(2);
    },
  );

  it("still says duplicate while the earlier report is open or being reviewed", async () => {
    const { ana, bob } = await answered("reviewing");

    expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
      "duplicate",
    );
    expect(await createReport(db, pictureReport(ana.id, bob.id))).toBe(
      "duplicate",
    );
    expect(await db.select().from(reports)).toHaveLength(2);
  });

  it("blocks the third report while the second is open, and works with a real dismissal", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    const [first] = await db.select().from(reports);
    expect(await dismissReport(db, admin.id, first?.id ?? "")).toBe(true);

    expect(await createReport(db, userReport(ana.id, bob.id))).toBe("reported");
    expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
      "duplicate",
    );
    expect(await db.select().from(reports)).toHaveLength(2);
  });

  it("keeps the limit of the day, so repeating is limited", async () => {
    const ana = await newUser();
    const targets = await Promise.all(
      Array.from({ length: dailyReportCap }, () => newUser()),
    );
    for (const target of targets) {
      await createReport(db, userReport(ana.id, target.id));
    }
    await db.update(reports).set({ status: "dismissed" });

    const again = await createReport(
      db,
      userReport(ana.id, targets[0]?.id ?? ""),
    );

    expect(again).toBe("limit");
  });

  it("keeps working if the migration has not been applied yet, with the old index", async () => {
    // The old index counts every report that is not cancelled. The code names no index, so it
    // works before and after migration 0028, whichever order the owner applies them in.
    const name = sql.identifier("reports_reporter_target_active_unique");
    const columns = sql.raw(
      `"reporter_id","target_type","target_id",coalesce("picture_url", '')`,
    );
    // The index is put back exactly as the migrations left it, read before it is dropped: a copy of
    // its text here went stale when 0038 added the review, and broke the tests of another file that
    // ran later (SAG-22).
    const { rows } = await db.execute(
      sql`SELECT pg_get_indexdef('reports_reporter_target_active_unique'::regclass) AS def`,
    );
    const current = String(rows[0]?.def);
    await db.execute(sql`DROP INDEX ${name}`);
    await db.execute(
      sql`CREATE UNIQUE INDEX ${name} ON "reports" USING btree (${columns}) WHERE "cancelled_at" is null`,
    );
    try {
      const ana = await newUser();
      const bob = await withPicture();

      expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
        "reported",
      );
      expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
        "duplicate",
      );
      // With the old index an answered report still blocks: that is the bug the migration fixes.
      await db.update(reports).set({ status: "resolved" });
      expect(await createReport(db, userReport(ana.id, bob.id))).toBe(
        "duplicate",
      );
    } finally {
      await db.execute(sql`DROP INDEX ${name}`);
      await db.execute(sql.raw(current));
    }
  });
});

describe("findMyReports", () => {
  it("finds the reporter's own standing reports, and the current picture only", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, pictureReport(ana.id, bob.id));

    const mine = await findMyReports(db, ana.id, bob.id, photo);
    expect(mine.user?.reason).toBe("spam");
    expect(mine.picture?.reason).toBe("violent");

    const afterNewPicture = await findMyReports(
      db,
      ana.id,
      bob.id,
      "https://img.clerk.com/photo-two",
    );
    expect(afterNewPicture.user).not.toBeNull();
    expect(afterNewPicture.picture).toBeNull();
  });

  it("tells nobody else, not even the person reported", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    const carl = await newUser();
    await createReport(db, userReport(ana.id, bob.id));

    expect(await findMyReports(db, bob.id, bob.id, photo)).toEqual({
      user: null,
      picture: null,
    });
    expect(await findMyReports(db, carl.id, bob.id, photo)).toEqual({
      user: null,
      picture: null,
    });
    expect(await findMyReports(db, bob.id, ana.id, null)).toEqual({
      user: null,
      picture: null,
    });
  });

  it("forgets an answered report, so the form is offered again, and keeps one being reviewed (SAG-147)", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, pictureReport(ana.id, bob.id));

    await db
      .update(reports)
      .set({ status: "reviewing" })
      .where(eq(reports.targetType, "user"));
    await db
      .update(reports)
      .set({ status: "resolved" })
      .where(eq(reports.targetType, "picture"));

    const mine = await findMyReports(db, ana.id, bob.id, photo);
    expect(mine.user?.status).toBe("reviewing");
    expect(mine.picture).toBeNull();

    await db.update(reports).set({ status: "dismissed" });
    expect(await findMyReports(db, ana.id, bob.id, photo)).toEqual({
      user: null,
      picture: null,
    });
  });

  it("forgets a cancelled report", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    const [row] = await db.select().from(reports);
    await cancelReport(db, ana.id, row?.id ?? "");

    expect((await findMyReports(db, ana.id, bob.id, photo)).user).toBeNull();
  });
});

describe("the record of picture uploads", () => {
  const record = (userId: string) => ({
    userId,
    sha256: "abc",
    result: "rejected" as const,
    scores: { erotica: 0.9 },
    ipAddress: "203.0.113.7",
  });

  it("keeps who, what and the answer", async () => {
    const ana = await newUser();

    await recordPictureUpload(db, record(ana.id));

    const [row] = await db.select().from(pictureUploads);
    expect(row).toMatchObject({
      userId: ana.id,
      sha256: "abc",
      result: "rejected",
      scores: { erotica: 0.9 },
      ipAddress: "203.0.113.7",
    });
  });

  it("takes a try with no answer and no address", async () => {
    const ana = await newUser();

    await recordPictureUpload(db, {
      ...record(ana.id),
      result: "unavailable",
      scores: null,
      ipAddress: null,
    });

    const [row] = await db.select().from(pictureUploads);
    expect(row?.scores).toBeNull();
    expect(row?.ipAddress).toBeNull();
  });

  it("refuses a result it does not know", async () => {
    const ana = await newUser();

    await expect(
      db.insert(pictureUploads).values({
        userId: ana.id,
        sha256: "abc",
        result: "maybe",
      }),
    ).rejects.toThrow();
  });

  it("deletes after 90 days and not before", async () => {
    const ana = await newUser();
    await recordPictureUpload(db, record(ana.id));
    await recordPictureUpload(db, record(ana.id));
    const [first] = await db.select().from(pictureUploads);
    await db.execute(
      sql`UPDATE picture_uploads SET created_at = now() - interval '89 days'`,
    );
    await db.execute(
      sql`UPDATE picture_uploads SET created_at = now() - interval '91 days'
          WHERE id = ${first?.id ?? ""}::uuid`,
    );

    expect(await prunePictureUploads(db)).toBe(1);

    const rows = await db.select().from(pictureUploads);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe(first?.id);
  });

  it("stays after the account is erased, and then goes with the time", async () => {
    const ana = await newUser();
    await recordPictureUpload(db, record(ana.id));

    await eraseAccount(db, ana.clerkId);
    expect(await db.select().from(pictureUploads)).toHaveLength(1);

    await db.execute(
      sql`UPDATE picture_uploads SET created_at = now() - interval '91 days'`,
    );
    await prunePictureUploads(db);
    expect(await db.select().from(pictureUploads)).toHaveLength(0);
  });

  it("makes the same hash the tools would", async () => {
    // The SHA-256 of "abc", from FIPS 180-2.
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("the export and the erasure", () => {
  it("export the reports the person made, and the record of their uploads", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await recordPictureUpload(db, {
      userId: ana.id,
      sha256: "abc",
      result: "allowed",
      scores: null,
      ipAddress: "203.0.113.7",
    });

    const data = await exportAccount(db, ana.id);

    const [bobRow] = await db.select().from(users).where(eq(users.id, bob.id));
    expect(data?.reportsMade).toEqual([
      expect.objectContaining({
        kind: "user",
        username: bobRow?.username,
        reason: "spam",
        status: "open",
        cancelledAt: null,
      }),
    ]);
    expect(data?.pictureUploads).toEqual([
      expect.objectContaining({
        sha256: "abc",
        result: "allowed",
        ipAddress: "203.0.113.7",
      }),
    ]);
  });

  it("never show a person the reports about them", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));

    const data = await exportAccount(db, bob.id);

    expect(data?.reportsMade).toEqual([]);
    expect(JSON.stringify(data)).not.toContain(ana.username);
  });

  it("leave out the username of an erased person", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await eraseAccount(db, bob.clerkId);

    const data = await exportAccount(db, ana.id);

    expect(data?.reportsMade[0]?.username).toBeNull();
  });

  it("keep a report after either account is erased", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, pictureReport(ana.id, bob.id));

    await eraseAccount(db, ana.clerkId);
    await eraseAccount(db, bob.clerkId);

    // The row stays; what it lost with Bob's erasure is tested below (SAG-235).
    const [row] = await db.select().from(reports);
    expect(row).toMatchObject({
      reporterId: ana.id,
      targetId: bob.id,
      reason: "violent",
    });
  });
});

describe("the reports about an erased person (SAG-235, ADR-085)", () => {
  const otherPhoto = "https://img.clerk.com/photo-two";
  const allReports = () =>
    db.select().from(reports).orderBy(reports.createdAt, reports.id);

  it("keep the reason and the dates, lose the text and the picture, and close", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, {
      ...userReport(ana.id, bob.id),
      details: "Bob wrote my address",
    });
    await createReport(
      db,
      pictureReport(ana.id, bob.id, { details: "a photo of Bob's house" }),
    );
    const before = await allReports();

    expect(await eraseAccount(db, bob.clerkId)).toBe(true);

    const after = await allReports();
    const [erased] = await db.select().from(users).where(eq(users.id, bob.id));
    expect(after).toHaveLength(2);
    after.forEach((row, index) => {
      expect(row).toMatchObject({
        reporterId: ana.id,
        targetId: bob.id,
        reason: before[index]?.reason,
        createdAt: before[index]?.createdAt,
        details: null,
        pictureUrl: null,
        status: "resolved",
        resolvedBy: null,
      });
      // Closed by the erasure: no moderator, and the time of the erasure itself.
      expect(row.resolvedAt).toEqual(erased?.deletedAt);
      expect(row.resolvedAt).toBeInstanceOf(Date);
    });
    // The reporter still sees the report in their data, without the text.
    expect((await exportAccount(db, ana.id))?.reportsMade).toEqual([
      expect.objectContaining({ reason: "spam", details: null }),
      expect.objectContaining({ reason: "violent", details: null }),
    ]);
  });

  it("keep the text and address of a report of minors, which stays open", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(
      db,
      pictureReport(ana.id, bob.id, {
        reason: "sexual_minors",
        details: "looks like a child",
      }),
    );

    await eraseAccount(db, bob.clerkId);

    const [row] = await allReports();
    expect(row).toMatchObject({
      details: "looks like a child",
      pictureUrl: photo,
      status: "open",
      resolvedAt: null,
    });
  });

  it("do not stop the erasure when one reporter has two open reports of two pictures", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    await createReport(db, pictureReport(ana.id, bob.id));
    await db
      .update(users)
      .set({ avatarUrl: otherPhoto })
      .where(eq(users.id, bob.id));
    await createReport(
      db,
      pictureReport(ana.id, bob.id, { pictureUrl: otherPhoto }),
    );

    expect(await eraseAccount(db, bob.clerkId)).toBe(true);

    expect(
      (await allReports()).map(({ pictureUrl, status }) => ({
        pictureUrl,
        status,
      })),
    ).toEqual([
      { pictureUrl: null, status: "resolved" },
      { pictureUrl: null, status: "resolved" },
    ]);
  });

  it("keep the answer of a report already answered, and do not answer a cancelled one", async () => {
    const admin = await newUser({ role: "admin" });
    const ana = await newUser();
    const cat = await newUser();
    const bob = await withPicture();
    await createReport(db, userReport(ana.id, bob.id));
    await createReport(db, userReport(cat.id, bob.id));
    const [dismissed, cancelled] = await allReports();
    await dismissReport(db, admin.id, dismissed?.id ?? "");
    await cancelReport(db, cat.id, cancelled?.id ?? "");
    const before = await allReports();

    await eraseAccount(db, bob.clerkId);

    const [first, second] = await allReports();
    expect(first).toMatchObject({
      status: "dismissed",
      resolvedBy: admin.id,
      resolvedAt: before[0]?.resolvedAt,
    });
    expect(second).toMatchObject({
      status: "open",
      resolvedAt: null,
      cancelledAt: before[1]?.cancelledAt,
    });
  });

  it("close one being reviewed and one about a review, which keeps its review", async () => {
    const ana = await newUser();
    const bob = await withPicture();
    const reviewId = randomUUID();
    await createReport(db, userReport(ana.id, bob.id));
    await db.update(reports).set({ status: "reviewing" });
    await createReport(db, {
      reporterId: ana.id,
      targetId: bob.id,
      kind: "review",
      reason: "spoiler",
      details: "Says who dies at the end.",
      pictureUrl: null,
      reviewId,
    });

    await eraseAccount(db, bob.clerkId);

    expect(
      (await allReports()).map(({ status, details, reviewId: id }) => ({
        status,
        details,
        reviewId: id,
      })),
    ).toEqual([
      { status: "resolved", details: null, reviewId: null },
      { status: "resolved", details: null, reviewId },
    ]);
  });

  it("leave alone the reports about somebody else, even those the erased person made", async () => {
    const ana = await newUser();
    const bob = await newUser();
    const cat = await withPicture();
    await createReport(db, {
      ...userReport(ana.id, cat.id),
      details: "Ana about Cat",
    });
    await createReport(
      db,
      pictureReport(bob.id, cat.id, { details: "Bob about Cat" }),
    );
    const before = await allReports();

    await eraseAccount(db, bob.clerkId);

    expect(await allReports()).toEqual(before);
  });
});
