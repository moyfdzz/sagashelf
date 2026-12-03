import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { auditLog, sagas } from "../server/db/schema";
import { saveSagas } from "../server/db/sagas";
import {
  addSagaMember,
  createSaga,
  moveSagaMember,
  removeSagaMember,
} from "../server/db/sagas-admin";
import { createTestDb } from "./test-database";
import { factories, failsWith, waitUntilBlockedBy } from "./test-helpers";

/** The places of the works of a saga (SAG-202): never two works in one place. */

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE sagas, audit_log, users RESTART IDENTITY CASCADE`,
  );
});

async function saga() {
  const admin = await newUser();
  const id = await createSaga(db, {
    slug: "dune",
    titles: { es: "Dune", en: "Dune" },
    actorId: admin.id,
  });
  if (!id) throw new Error("The saga was not created");
  return { admin, id };
}

async function sagaWith(qids: string[]) {
  const made = await saga();
  for (const qid of qids) await addSagaMember(db, made.id, qid, made.admin.id);
  return made;
}

const placesOf = async (id: string) =>
  (
    await db.execute<{ qid: string; position: number }>(
      sql`SELECT qid, position FROM saga_wikidata_members WHERE saga_id = ${id}::uuid ORDER BY position, qid`,
    )
  ).rows.map((row) => `${row.qid}:${row.position}`);

const countOf = async (action: string) =>
  (await db.select().from(auditLog)).filter((row) => row.action === action)
    .length;

/**
 * Runs `write` while another connection holds an open transaction that ran `first`; once `write`
 * waits for it, that connection runs `then` and commits. Gives what `write` answered.
 */
async function interleaved<T>(
  first: (query: (text: string) => Promise<unknown>) => Promise<unknown>,
  write: () => Promise<T>,
  then: (
    query: (text: string) => Promise<unknown>,
  ) => Promise<unknown> = async () => undefined,
): Promise<T> {
  const other = await pool.connect();
  try {
    const query = (text: string) => other.query(text);
    await other.query("BEGIN");
    const { rows } = await other.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid",
    );
    await first(query);
    const result = write();
    await waitUntilBlockedBy(db, Number(rows[0]?.pid));
    await then(query);
    await other.query("COMMIT");
    return await result;
  } finally {
    other.release();
  }
}

describe("the place of each work of a saga", () => {
  it("refuses two works in the same place, through the table", async () => {
    const { id } = await sagaWith(["Q1"]);

    expect(
      await failsWith(
        db.execute(
          sql`INSERT INTO saga_wikidata_members (saga_id, qid, position) VALUES (${id}::uuid, 'Q2', 0)`,
        ),
      ),
    ).toEqual({
      code: "23505",
      constraint: "saga_wikidata_members_saga_position_unique",
    });
  });

  it.each([
    ["Q3", "up", ["Q1:0", "Q3:1", "Q2:2"]],
    ["Q2", "down", ["Q1:0", "Q3:1", "Q2:2"]],
  ] as const)(
    "moves %s %s apart from a work that shared its place, numbering from 0",
    async (qid, direction, places) => {
      const { admin, id } = await saga();

      // A tie made before the rule existed: the rule waits until the commit, and the move must
      // leave none by then, or the commit fails.
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SET CONSTRAINTS saga_wikidata_members_saga_position_unique DEFERRED`,
        );
        await tx.execute(sql`
          INSERT INTO saga_wikidata_members (saga_id, qid, position)
          VALUES (${id}::uuid, 'Q1', 0), (${id}::uuid, 'Q2', 1), (${id}::uuid, 'Q3', 1)`);

        expect(await moveSagaMember(tx, id, qid, direction, admin.id)).toBe(
          true,
        );
      });

      expect(await placesOf(id)).toEqual(places);
    },
  );

  it("writes only the works whose place changes", async () => {
    const { admin, id } = await sagaWith(["Q1", "Q2", "Q3", "Q4"]);
    const stamps = async () =>
      (
        await db.execute<{ qid: string; updated_at: string }>(
          sql`SELECT qid, updated_at::text FROM saga_wikidata_members WHERE saga_id = ${id}::uuid AND qid IN ('Q1', 'Q4') ORDER BY qid`,
        )
      ).rows;
    const before = await stamps();

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await moveSagaMember(db, id, "Q3", "up", admin.id)).toBe(true);

    expect(await placesOf(id)).toEqual(["Q1:0", "Q3:1", "Q2:2", "Q4:3"]);
    expect(await stamps()).toEqual(before);
  });

  it("does not number the works again when the first one cannot go up", async () => {
    const { admin, id } = await sagaWith(["Q1", "Q2", "Q3"]);
    await removeSagaMember(db, id, "Q2", admin.id);

    expect(await moveSagaMember(db, id, "Q1", "up", admin.id)).toBe(false);

    // The hole the removal left stays: nothing was written.
    expect(await placesOf(id)).toEqual(["Q1:0", "Q3:2"]);
  });

  it("lets the sync of the curated file put the works of a saga in a new order", async () => {
    const entry = {
      slug: "attack-on-titan",
      titles: { es: "Ataque a los Titanes", en: "Attack on Titan" },
      hash: "h1",
      members: ["Q1", "Q2", "Q3"],
    };
    await saveSagas(db, [entry]);
    await saveSagas(db, [
      { ...entry, hash: "h2", members: ["Q3", "Q1", "Q2"] },
    ]);

    const [row] = await db.select().from(sagas);
    if (!row) throw new Error("The saga was not saved");
    expect(await placesOf(row.id)).toEqual(["Q3:0", "Q1:1", "Q2:2"]);
  });
});

describe("two changes of one saga at the same moment", () => {
  it("adds a work after another add that took the same place", async () => {
    const { admin, id } = await saga();

    const added = await interleaved(
      // Another add has written its work at the first place and not committed yet.
      (query) =>
        query(
          `INSERT INTO saga_wikidata_members (saga_id, qid, position) VALUES ('${id}', 'Q1', 0)`,
        ),
      () => addSagaMember(db, id, "Q2", admin.id),
    );

    expect(added).toEqual({ found: true, added: true });
    expect(await placesOf(id)).toEqual(["Q1:0", "Q2:1"]);
    // The add that clashed was undone whole: one record of the add, not two.
    expect(await countOf("saga.member_add")).toBe(1);
  });

  it("moves a work after another move of the same saga, from the order that move left", async () => {
    const { admin, id } = await sagaWith(["Q1", "Q2", "Q3"]);
    const before = await countOf("saga.member_move");

    const moved = await interleaved(
      // Another move holds the saga and has put Q2 before Q1, not committed yet.
      async (query) => {
        await query(`SELECT id FROM sagas WHERE id = '${id}' FOR UPDATE`);
        await query(
          `UPDATE saga_wikidata_members SET position = CASE qid WHEN 'Q1' THEN 1 ELSE 0 END WHERE saga_id = '${id}' AND qid IN ('Q1', 'Q2')`,
        );
      },
      () => moveSagaMember(db, id, "Q3", "up", admin.id),
    );

    expect(moved).toBe(true);
    expect(await placesOf(id)).toEqual(["Q2:0", "Q3:1", "Q1:2"]);
    expect((await countOf("saga.member_move")) - before).toBe(1);
  });

  it.each([
    [
      "an add",
      (id: string, actor: string) => addSagaMember(db, id, "Q4", actor),
      ["Q1:0", "Q2:1", "Q3:2", "Q9:3", "Q4:4"],
    ],
    [
      "a move",
      (id: string, actor: string) => moveSagaMember(db, id, "Q3", "up", actor),
      ["Q1:0", "Q3:1", "Q2:2", "Q9:3"],
    ],
  ])(
    "takes the saga before its works, as the sync does, so %s and the sync never wait for each other",
    async (_, write, places) => {
      const { admin, id } = await sagaWith(["Q1", "Q2", "Q3"]);

      await interleaved(
        // Like the sync: the saga's row first, then its works.
        (query) =>
          query(`UPDATE sagas SET updated_at = now() WHERE id = '${id}'`),
        (): Promise<unknown> => write(id, admin.id),
        async (query) => {
          await query(
            `UPDATE saga_wikidata_members SET updated_at = now() WHERE saga_id = '${id}' AND qid = 'Q2'`,
          );
          await query(
            `INSERT INTO saga_wikidata_members (saga_id, qid, position) VALUES ('${id}', 'Q9', 3)`,
          );
        },
      );

      expect(await placesOf(id)).toEqual(places);
    },
  );
});
