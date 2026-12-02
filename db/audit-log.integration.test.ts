import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { auditLog, users } from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories, failsWith } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE audit_log, users RESTART IDENTITY CASCADE`);
});

/** One row of the record, written as the app writes them. */
async function logged(actorId: string | null) {
  const [row] = await db
    .insert(auditLog)
    .values({
      actorId,
      action: "saga.publish",
      targetType: "saga",
      metadata: { slug: "dune" },
    })
    .returning();
  if (!row) throw new Error("The row was not written");
  return row;
}

const refused = { code: "42501", constraint: undefined };

describe("the audit log is append-only (SAG-203)", () => {
  it("refuses to change a row, and the row stays as it was", async () => {
    const admin = await newUser();
    const row = await logged(admin.id);

    expect(
      await failsWith(
        db.update(auditLog).set({ action: "x" }).where(eq(auditLog.id, row.id)),
      ),
    ).toEqual(refused);
    expect(
      await failsWith(
        db
          .update(auditLog)
          .set({ metadata: { slug: "other" } })
          .where(eq(auditLog.id, row.id)),
      ),
    ).toEqual(refused);
    expect(await db.select().from(auditLog)).toEqual([row]);
  });

  it("refuses to delete a row", async () => {
    const row = await logged(null);

    expect(
      await failsWith(db.delete(auditLog).where(eq(auditLog.id, row.id))),
    ).toEqual(refused);
    expect(await db.select().from(auditLog)).toEqual([row]);
  });

  it("refuses an UPDATE written by hand that only takes who did it away", async () => {
    const admin = await newUser();
    const row = await logged(admin.id);

    expect(
      await failsWith(
        db
          .update(auditLog)
          .set({ actorId: null })
          .where(eq(auditLog.id, row.id)),
      ),
    ).toEqual(refused);
    expect((await db.select().from(auditLog))[0]?.actorId).toBe(admin.id);
  });

  it("lets an account row be deleted: its rows keep what was done, without who", async () => {
    const admin = await newUser();
    const other = await newUser();
    const row = await logged(admin.id);
    const kept = await logged(other.id);

    await db.delete(users).where(eq(users.id, admin.id));

    expect(
      await db.select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id),
    ).toEqual([{ ...row, actorId: null }, kept]);
  });

  it("refuses a change from inside another trigger that does more than take who did it away", async () => {
    const admin = await newUser();
    const other = await newUser();
    const row = await logged(admin.id);

    // A trigger runs one level deeper, like the foreign key's, but changes more than it does: the
    // action too, or who did it to somebody else. The ids are UUIDs made by the database.
    for (const change of [
      // Only who did it, but the account is still there: not the key of a deleted account.
      "actor_id = NULL",
      "actor_id = NULL, action = 'x'",
      `actor_id = '${other.id}'::uuid`,
    ]) {
      expect(await pokeFromATrigger(change)).toEqual(refused);
    }
    expect(await db.select().from(auditLog)).toEqual([row]);
  });

  /** Runs `UPDATE audit_log SET <change>` from inside a trigger of a temporary table. */
  function pokeFromATrigger(change: string) {
    return failsWith(
      db.transaction(async (tx) => {
        await tx.execute(sql`CREATE TEMP TABLE poke (id int) ON COMMIT DROP`);
        await tx.execute(sql`
          CREATE FUNCTION pg_temp.poke_log() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            UPDATE audit_log SET ${sql.raw(change)};
            RETURN NEW;
          END $$`);
        await tx.execute(sql`
          CREATE TRIGGER poke AFTER INSERT ON poke
          FOR EACH ROW EXECUTE FUNCTION pg_temp.poke_log()`);
        await tx.execute(sql`INSERT INTO poke VALUES (1)`);
      }),
    );
  }

  it("refuses any other change made while the account is being deleted", async () => {
    const admin = await newUser();
    const other = await newUser();
    const row = await logged(admin.id);

    // A trigger of `users` that runs before the key's (names in capitals sort first) and does
    // more than the key: it changes the action, or hands the row to somebody else.
    for (const change of [
      "actor_id = NULL, action = 'x'",
      `actor_id = '${other.id}'::uuid`,
    ]) {
      expect(await deleteWithATrigger(admin.id, change)).toEqual(refused);
    }
    // The same statement deletes the account and writes the NULL itself, not through the key.
    expect(
      await failsWith(
        db.execute(sql`
          WITH gone AS (DELETE FROM users WHERE id = ${admin.id}::uuid RETURNING id)
          UPDATE audit_log SET actor_id = NULL WHERE actor_id IN (SELECT id FROM gone)`),
      ),
    ).toEqual(refused);
    expect(await db.select().from(auditLog)).toEqual([row]);
  });

  /** Deletes the account while a trigger of `users` runs `UPDATE audit_log SET <change>`. */
  function deleteWithATrigger(userId: string, change: string) {
    return failsWith(
      db.transaction(async (tx) => {
        await tx.execute(sql`
          CREATE FUNCTION pg_temp.poke_on_delete() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            UPDATE audit_log SET ${sql.raw(change)} WHERE actor_id = OLD.id;
            RETURN OLD;
          END $$`);
        await tx.execute(sql`
          CREATE TRIGGER "A_poke" AFTER DELETE ON users
          FOR EACH ROW EXECUTE FUNCTION pg_temp.poke_on_delete()`);
        await tx.execute(sql`DELETE FROM users WHERE id = ${userId}::uuid`);
      }),
    );
  }

  it("still lets the tests and the reset of staging empty the table", async () => {
    await logged(null);

    await db.execute(sql`TRUNCATE audit_log`);

    expect(await db.$count(auditLog)).toBe(0);
  });
});
