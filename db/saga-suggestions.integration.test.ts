import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  acceptSuggestion,
  findSuggestableSaga,
  listPendingSuggestions,
  rejectSuggestion,
  suggestionsForExport,
  suggestSagaWork,
} from "../server/db/saga-suggestions";
import {
  auditLog,
  sagas,
  sagaSuggestions,
  sagaWikidataMembers,
} from "../server/db/schema";
import { maxPendingSuggestions } from "../server/sagas/suggestion-values";
import { createTestDb } from "./test-database";
import { factories, failsWith } from "./test-helpers";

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

async function newSaga(
  slug: string,
  values: Partial<typeof sagas.$inferInsert> = {},
) {
  const [row] = await db
    .insert(sagas)
    .values({ slug, title: `Saga ${slug}`, ...values })
    .returning();
  if (!row) throw new Error("The saga was not created");
  return row;
}

const suggestion = (
  authorId: string,
  sagaId: string,
  work = "The missing sequel",
) => ({ authorId, sagaId, work, qid: null, note: null });

async function suggestionsOf(sagaId: string) {
  return db
    .select()
    .from(sagaSuggestions)
    .where(eq(sagaSuggestions.sagaId, sagaId))
    .orderBy(asc(sagaSuggestions.createdAt), asc(sagaSuggestions.id));
}

async function onlySuggestion(sagaId: string) {
  const [row] = await suggestionsOf(sagaId);
  if (!row) throw new Error("No suggestion");
  return row;
}

describe("findSuggestableSaga", () => {
  it("finds a published saga with a name in each language, and never a draft", async () => {
    await newSaga("dune", { titles: { es: "Duna" } });
    await newSaga("draft", { status: "draft" });

    expect(await findSuggestableSaga(db, "dune")).toMatchObject({
      slug: "dune",
      titles: { es: "Duna", en: "Saga dune" },
    });
    expect(await findSuggestableSaga(db, "draft")).toBeNull();
    expect(await findSuggestableSaga(db, "missing")).toBeNull();
  });
});

describe("suggestSagaWork", () => {
  it("saves a suggestion that waits, with the item and the note as given", async () => {
    const ana = await newUser();
    const saga = await newSaga("dune");

    expect(
      await suggestSagaWork(db, {
        authorId: ana.id,
        sagaId: saga.id,
        work: "https://www.wikidata.org/wiki/Q190192",
        qid: "Q190192",
        note: "The first film",
      }),
    ).toBe("sent");

    expect(await onlySuggestion(saga.id)).toMatchObject({
      authorId: ana.id,
      work: "https://www.wikidata.org/wiki/Q190192",
      qid: "Q190192",
      note: "The first film",
      state: "pending",
    });
  });

  it("refuses the same work twice while it waits, whatever its case, and lets another person send it", async () => {
    const [ana, bob] = [await newUser(), await newUser()];
    const saga = await newSaga("dune");

    expect(await suggestSagaWork(db, suggestion(ana.id, saga.id))).toBe("sent");
    expect(
      await suggestSagaWork(
        db,
        suggestion(ana.id, saga.id, "THE MISSING SEQUEL"),
      ),
    ).toBe("duplicate");
    expect(await suggestSagaWork(db, suggestion(bob.id, saga.id))).toBe("sent");
    expect(await suggestionsOf(saga.id)).toHaveLength(2);
  });

  it("lets the same work be sent again once the first was decided", async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune");
    await suggestSagaWork(db, suggestion(ana.id, saga.id));
    expect(
      await rejectSuggestion(db, admin.id, (await onlySuggestion(saga.id)).id),
    ).toBe(true);

    expect(await suggestSagaWork(db, suggestion(ana.id, saga.id))).toBe("sent");
  });

  it(`stops at ${maxPendingSuggestions} waiting, and a decision makes room`, async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune");
    for (let i = 0; i < maxPendingSuggestions; i += 1) {
      expect(
        await suggestSagaWork(db, suggestion(ana.id, saga.id, `Work ${i}`)),
      ).toBe("sent");
    }

    expect(
      await suggestSagaWork(db, suggestion(ana.id, saga.id, "One more")),
    ).toBe("limit");
    expect(await suggestionsOf(saga.id)).toHaveLength(maxPendingSuggestions);

    await rejectSuggestion(db, admin.id, (await onlySuggestion(saga.id)).id);
    expect(
      await suggestSagaWork(db, suggestion(ana.id, saga.id, "One more")),
    ).toBe("sent");
  });

  it("answers unavailable and writes nothing for a draft or a saga that is gone", async () => {
    const ana = await newUser();
    const draft = await newSaga("draft", { status: "draft" });

    expect(await suggestSagaWork(db, suggestion(ana.id, draft.id))).toBe(
      "unavailable",
    );
    expect(
      await suggestSagaWork(
        db,
        suggestion(ana.id, "00000000-0000-7000-8000-000000000000"),
      ),
    ).toBe("unavailable");
    expect(await db.select().from(sagaSuggestions)).toHaveLength(0);
  });
});

describe("the rules of the table", () => {
  it("refuses an empty or too long work, a too long note and an item that is not one", async () => {
    const ana = await newUser();
    const saga = await newSaga("dune");
    const row = { sagaId: saga.id, authorId: ana.id, work: "A work" };

    for (const [values, constraint] of [
      [{ ...row, work: "" }, "saga_suggestions_work_length_check"],
      [{ ...row, work: "w".repeat(201) }, "saga_suggestions_work_length_check"],
      [{ ...row, note: "n".repeat(501) }, "saga_suggestions_note_length_check"],
      [{ ...row, qid: "Q12x" }, "saga_suggestions_qid_check"],
      [{ ...row, qid: "q12" }, "saga_suggestions_qid_check"],
    ] as const) {
      expect(
        await failsWith(db.insert(sagaSuggestions).values(values)),
        constraint,
      ).toEqual({ code: "23514", constraint });
    }

    // The longest of each is taken; an emoji is one character.
    await db.insert(sagaSuggestions).values({
      ...row,
      work: "😀".repeat(200),
      note: "😀".repeat(500),
      qid: "Q123456789012",
    });
  });

  it("refuses the same waiting work by the same person for the same saga, any case", async () => {
    const ana = await newUser();
    const saga = await newSaga("dune");
    await db
      .insert(sagaSuggestions)
      .values({ sagaId: saga.id, authorId: ana.id, work: "Dune Messiah" });

    expect(
      await failsWith(
        db
          .insert(sagaSuggestions)
          .values({ sagaId: saga.id, authorId: ana.id, work: "dune messiah" }),
      ),
    ).toEqual({ code: "23505", constraint: "saga_suggestions_pending_unique" });
    // Decided, it no longer counts.
    await db.insert(sagaSuggestions).values({
      sagaId: saga.id,
      authorId: ana.id,
      work: "dune messiah",
      state: "rejected",
    });
  });

  it("goes with its saga", async () => {
    const ana = await newUser();
    const saga = await newSaga("dune");
    await suggestSagaWork(db, suggestion(ana.id, saga.id));

    await db.delete(sagas).where(eq(sagas.id, saga.id));

    expect(await db.select().from(sagaSuggestions)).toHaveLength(0);
  });
});

describe("listPendingSuggestions", () => {
  it("lists only what waits, oldest first, with the saga and the author, a page at a time", async () => {
    const [ana, bob, admin] = [
      await newUser({ username: "ana_reads" }),
      await newUser({ username: "bob_reads" }),
      await newUser({ role: "admin" }),
    ];
    const dune = await newSaga("dune", { titles: { es: "Duna", en: "Dune" } });
    const alien = await newSaga("alien");
    await suggestSagaWork(db, {
      ...suggestion(ana.id, dune.id, "First"),
      qid: "Q1",
      note: "A note",
    });
    await suggestSagaWork(db, suggestion(bob.id, alien.id, "Second"));
    await suggestSagaWork(db, suggestion(bob.id, dune.id, "Decided"));
    const decided = (await suggestionsOf(dune.id)).find(
      (row) => row.work === "Decided",
    );
    if (!decided) throw new Error("No decided suggestion");
    await rejectSuggestion(db, admin.id, decided.id);

    const all = await listPendingSuggestions(db, 10, 0);

    expect(
      all.map((row) => [
        row.work,
        row.sagaSlug,
        row.username,
        row.qid,
        row.note,
      ]),
    ).toEqual([
      ["First", "dune", "ana_reads", "Q1", "A note"],
      ["Second", "alien", "bob_reads", null, null],
    ]);
    expect(all[0]?.sagaTitles).toEqual({ es: "Duna", en: "Dune" });
    expect(
      (await listPendingSuggestions(db, 1, 1)).map((row) => row.work),
    ).toEqual(["Second"]);
  });
});

describe("acceptSuggestion", () => {
  it("adds the item at the end of the story, gives the saga to the screen and writes both entries", async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune");
    await db.insert(sagaWikidataMembers).values([
      { sagaId: saga.id, qid: "Q10", position: 0 },
      { sagaId: saga.id, qid: "Q11", position: 1 },
    ]);
    await suggestSagaWork(db, suggestion(ana.id, saga.id, "Dune Messiah"));
    const { id } = await onlySuggestion(saga.id);

    expect(await acceptSuggestion(db, admin.id, id, "Q12")).toBe("accepted");

    const members = await db
      .select({
        qid: sagaWikidataMembers.qid,
        position: sagaWikidataMembers.position,
      })
      .from(sagaWikidataMembers)
      .where(eq(sagaWikidataMembers.sagaId, saga.id))
      .orderBy(asc(sagaWikidataMembers.position));
    expect(members).toEqual([
      { qid: "Q10", position: 0 },
      { qid: "Q11", position: 1 },
      { qid: "Q12", position: 2 },
    ]);
    expect(await onlySuggestion(saga.id)).toMatchObject({
      state: "approved",
      qid: "Q12",
    });
    const [after] = await db.select().from(sagas).where(eq(sagas.id, saga.id));
    expect(after?.origin).toBe("admin");
    const entries = await db
      .select()
      .from(auditLog)
      .orderBy(asc(auditLog.action));
    expect(
      entries.map((row) => [
        row.actorId,
        row.action,
        row.targetType,
        row.targetId,
        row.metadata,
      ]),
    ).toEqual([
      [
        admin.id,
        "saga.member_add",
        "saga",
        saga.id,
        { qid: "Q12", suggestion: id },
      ],
      [
        admin.id,
        "saga_suggestion.approved",
        "saga_suggestion",
        id,
        { qid: "Q12", saga: saga.id },
      ],
    ]);
  });

  it("approves a work the saga already has without adding it twice", async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune", { origin: "file" });
    await db
      .insert(sagaWikidataMembers)
      .values({ sagaId: saga.id, qid: "Q10", position: 0 });
    await suggestSagaWork(db, suggestion(ana.id, saga.id));
    const { id } = await onlySuggestion(saga.id);

    expect(await acceptSuggestion(db, admin.id, id, "Q10")).toBe(
      "already_there",
    );

    expect(await db.select().from(sagaWikidataMembers)).toHaveLength(1);
    expect((await onlySuggestion(saga.id)).state).toBe("approved");
    // Nothing changed in the saga, so the file still owns it.
    const [after] = await db.select().from(sagas).where(eq(sagas.id, saga.id));
    expect(after?.origin).toBe("file");
    expect((await db.select().from(auditLog)).map((row) => row.action)).toEqual(
      ["saga_suggestion.approved"],
    );
  });

  it("does nothing for a suggestion already decided or that does not exist", async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune");
    await suggestSagaWork(db, suggestion(ana.id, saga.id));
    const { id } = await onlySuggestion(saga.id);
    await rejectSuggestion(db, admin.id, id);

    expect(await acceptSuggestion(db, admin.id, id, "Q12")).toBe("changed");
    expect(
      await acceptSuggestion(
        db,
        admin.id,
        "00000000-0000-7000-8000-000000000000",
        "Q12",
      ),
    ).toBe("changed");

    expect(await db.select().from(sagaWikidataMembers)).toHaveLength(0);
    expect((await onlySuggestion(saga.id)).state).toBe("rejected");
    expect((await db.select().from(auditLog)).map((row) => row.action)).toEqual(
      ["saga_suggestion.rejected"],
    );
  });
});

describe("rejectSuggestion", () => {
  it("turns it down once, with its entry, and changes nothing in the saga", async () => {
    const [ana, admin] = [await newUser(), await newUser({ role: "admin" })];
    const saga = await newSaga("dune");
    await suggestSagaWork(db, suggestion(ana.id, saga.id));
    const { id } = await onlySuggestion(saga.id);

    expect(await rejectSuggestion(db, admin.id, id)).toBe(true);
    expect(await rejectSuggestion(db, admin.id, id)).toBe(false);

    expect((await onlySuggestion(saga.id)).state).toBe("rejected");
    expect(await db.select().from(sagaWikidataMembers)).toHaveLength(0);
    expect(
      (await db.select().from(auditLog)).map((row) => [
        row.actorId,
        row.action,
        row.targetId,
        row.metadata,
      ]),
    ).toEqual([[admin.id, "saga_suggestion.rejected", id, { saga: saga.id }]]);
  });
});

describe("suggestionsForExport", () => {
  it("gives the saga, the work and the note of the person's own suggestions, never the decision", async () => {
    const [ana, bob, admin] = [
      await newUser(),
      await newUser(),
      await newUser({ role: "admin" }),
    ];
    const saga = await newSaga("dune");
    await suggestSagaWork(db, {
      ...suggestion(ana.id, saga.id, "First"),
      note: "Why",
    });
    await suggestSagaWork(db, suggestion(ana.id, saga.id, "Second"));
    await suggestSagaWork(db, suggestion(bob.id, saga.id, "Bob's"));
    const first = (await suggestionsOf(saga.id)).find(
      (row) => row.work === "First",
    );
    if (!first) throw new Error("No first suggestion");
    await acceptSuggestion(db, admin.id, first.id, "Q1");

    const exported = await suggestionsForExport(db, ana.id);

    expect(
      exported.map(({ saga, work, note }) => ({ saga, work, note })),
    ).toEqual([
      { saga: "dune", work: "First", note: "Why" },
      { saga: "dune", work: "Second", note: null },
    ]);
    expect(
      exported.every((row) => !Number.isNaN(Date.parse(row.createdAt))),
    ).toBe(true);
  });
});
