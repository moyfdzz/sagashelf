import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eraseAccount } from "../server/db/erase-user";
import { writeEntries, type EntryToWrite } from "../server/db/import";
import {
  cancelImport,
  claimImportRows,
  enqueueImport,
  finishImportRows,
  hasRoomInQueue,
  latestImportProgress,
  pruneImportJobs,
  skippedShown,
  startImport,
} from "../server/db/import-queue";
import * as schema from "../server/db/schema";
import { saveMedia } from "../server/db/media-store";
import { processImportBatch } from "../server/jobs/process-imports";
import { ProviderError } from "../server/providers/http";
import { runImport } from "../server/library/import";
import { parseImportFile } from "../server/library/import-file";
import {
  importsPerDay,
  maxWaitingTitles,
} from "../server/library/import-limits";
import type { MediaProvider, NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";
import { factories, waitUntilBlockedBy } from "./test-helpers";

const { db, pool } = createTestDb();
const { importRows, libraryEntries, users } = schema;
const { newUser, newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

const movie = (id: number): NormalizedMedia => ({
  type: "movie",
  title: `Movie ${id}`,
  originalTitle: null,
  year: 2014,
  synopsis: {},
  imageUrl: null,
  status: "finished",
  popularity: 1,
  externalId: { provider: "tmdb", id: `movie/${id}` },
});

/** A provider that knows these ids; any other is "not found", and the ones in `down` throw. */
function provider(known: number[], down: number[] = []): MediaProvider {
  return {
    id: "tmdb",
    capabilities: { types: ["movie"], parts: false, trending: false },
    attribution: {
      name: "TMDB",
      url: "https://www.themoviedb.org",
      notice: "",
    },
    search: vi.fn(),
    getById: vi.fn(async (externalId: string) => {
      const n = Number(externalId.split("/")[1]);
      if (down.includes(n)) throw new Error("down");
      return known.includes(n) ? movie(n) : null;
    }),
    getParts: vi.fn(async () => []),
  };
}

const entry = (n: number) => ({
  title: `Movie ${n}`,
  source: { provider: "tmdb", id: `movie/${n}` },
  status: "completed",
  progress: 0,
  progressUnit: null,
  progressTotal: null,
  score: 8,
  startedAt: null,
  finishedAt: null,
  notes: null,
  viewings: [],
});

/** Uploads a file of these movies: everything the provider knows waits in the queue. */
async function upload(
  userId: string,
  numbers: number[],
  options: { replace?: boolean } = {},
) {
  const parsed = parseImportFile(
    JSON.stringify({ schemaVersion: 1, libraryEntries: numbers.map(entry) }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return runImport({ db, providers: [provider([])] }, userId, parsed.value, {
    replace: options.replace ?? false,
    locale: "es",
  });
}

const run = (tmdb: MediaProvider) =>
  processImportBatch({ db, providers: [tmdb] });

/** A run that takes only this many rows, for a test of what is left waiting after one. */
const shortRun = (tmdb: MediaProvider, rowsPerRun: number) =>
  processImportBatch(
    { db, providers: [tmdb] },
    { limits: { rowsPerRun, peoplePerRun: 6 } },
  );

async function rows() {
  return (
    await db.execute(
      sql`SELECT j.user_id, r.title, r.state, r.reason, r.attempts, r.retry_at > now() AS waits,
                 r.retry_at > now() + interval '45 minutes' AND r.retry_at < now() + interval '55 minutes' AS next_run,
                 r.retry_at = (date_trunc('day', now() AT TIME ZONE 'utc') + interval '1 day') AT TIME ZONE 'utc' AS until_midnight
          FROM import_rows r JOIN import_jobs j ON j.id = r.job_id
          ORDER BY j.created_at, r.position`,
    )
  ).rows;
}

const libraryOf = async (userId: string) =>
  (
    await db
      .select({ id: libraryEntries.mediaId })
      .from(libraryEntries)
      .where(eq(libraryEntries.userId, userId))
  ).length;

async function setBudgetUsed(userId: string, used: number) {
  await db
    .update(users)
    .set({
      titleFetchesDay: sql`(now() AT TIME ZONE 'utc')::date`,
      titleFetchesCount: used,
    })
    .where(eq(users.id, userId));
}

describe("the batch of the import queue (SAG-241)", () => {
  it("saves the waiting titles, writes them to the library and leaves no row for them", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3]);

    const tmdb = provider([1, 2, 3]);
    const summary = await run(tmdb);

    expect(summary).toMatchObject({ taken: 3, added: 3, skipped: 0 });
    expect(tmdb.getById).toHaveBeenCalledTimes(3);
    expect(await libraryOf(ana.id)).toBe(3);
    expect(await rows()).toEqual([]);
    expect(await latestImportProgress(db, ana.id)).toMatchObject({
      total: 3,
      added: 3,
      pending: 0,
      skippedCount: 0,
    });
    // Written by hand: three titles from the provider used three units of the day.
    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row?.titleFetchesCount).toBe(3);
  });

  it("shares the rows of a run in equal parts between the people who wait (SAG-331)", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await upload(ana.id, [1, 2, 3, 4]);
    await upload(luis.id, [11, 12, 13, 14]);

    const summary = await processImportBatch(
      { db, providers: [provider([1, 2, 3, 4, 11, 12, 13, 14])] },
      { limits: { rowsPerRun: 6, peoplePerRun: 6 } },
    );

    // Written by hand: 6 rows between 2 people are 3 each.
    expect(summary.taken).toBe(6);
    expect(await libraryOf(ana.id)).toBe(3);
    expect(await libraryOf(luis.id)).toBe(3);
  });

  it("gives a person alone every row of a run, and no more", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3, 4, 5, 6]);

    const summary = await processImportBatch(
      { db, providers: [provider([1, 2, 3, 4, 5, 6])] },
      { limits: { rowsPerRun: 5, peoplePerRun: 6 } },
    );

    expect(summary.taken).toBe(5);
    expect(await libraryOf(ana.id)).toBe(5);
  });

  it("never takes more than the rows of a run when they do not divide evenly", async () => {
    const people = [await newUser(), await newUser(), await newUser()];
    for (const [index, person] of people.entries()) {
      await upload(
        person.id,
        [1, 2, 3, 4].map((n) => index * 10 + n),
      );
    }

    const summary = await processImportBatch(
      { db, providers: [provider([])] },
      { limits: { rowsPerRun: 10, peoplePerRun: 6 } },
    );

    // Written by hand: 10 between 3 is 3 each, 9 in all.
    expect(summary.taken).toBe(9);
  });

  it("takes titles from at most 6 people, the ones waiting longest, with the numbers of a real run", async () => {
    const people = [];
    for (let index = 0; index < 7; index++) {
      const person = await newUser();
      await upload(person.id, [index * 10 + 1, index * 10 + 2]);
      people.push(person);
    }
    const known = people.flatMap((_, index) => [
      index * 10 + 1,
      index * 10 + 2,
    ]);

    const summary = await run(provider(known));

    // Written by hand: 6 people with 2 titles each; the seventh waits for the next run.
    expect(summary.taken).toBe(12);
    for (const person of people.slice(0, 6)) {
      expect(await libraryOf(person.id)).toBe(2);
    }
    expect(await libraryOf(people[6]?.id ?? "")).toBe(0);
  });

  it("gives a title back at once, with no try and no unit, when our own pace did not send the call (SAG-331)", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);
    const tmdb = provider([1, 2]);
    vi.mocked(tmdb.getById).mockRejectedValue(
      new ProviderError("tmdb", "rate_limited"),
    );

    const summary = await processImportBatch(
      { db, providers: [tmdb] },
      { sleep: async () => undefined },
    );

    // The first title was asked for 3 times and stopped the provider; the second never was.
    expect(tmdb.getById).toHaveBeenCalledTimes(3);
    expect(summary).toMatchObject({ taken: 2, released: 2, retried: 0 });
    // Due at once, not after the 15 minutes of the lease or the hour of a try.
    expect(await rows()).toEqual([
      expect.objectContaining({ state: "pending", attempts: 0, waits: false }),
      expect.objectContaining({ state: "pending", attempts: 0, waits: false }),
    ]);
    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row?.titleFetchesCount).toBe(0);
    // And the job is not over: nothing was told.
    expect((await latestImportProgress(db, ana.id))?.pending).toBe(2);
  });

  it("stops at the budget of the day and holds the rest of that person until tomorrow", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await setBudgetUsed(ana.id, 299);
    await upload(ana.id, [1, 2, 3]);
    await upload(luis.id, [11]);

    const summary = await run(provider([1, 2, 3, 11]));

    expect(summary).toMatchObject({ added: 2, dayOver: 1 });
    expect(await libraryOf(ana.id)).toBe(1);
    const waiting = (await rows()).filter((row) => row.user_id === ana.id);
    expect(waiting).toEqual([
      expect.objectContaining({ state: "pending", until_midnight: true }),
      expect.objectContaining({ state: "pending", until_midnight: true }),
    ]);
    // Nothing of hers is tried again now, and Luis is not held back by her.
    const again = await run(provider([2, 3]));
    expect(again.taken).toBe(0);
    expect(await libraryOf(luis.id)).toBe(1);
  });

  it("spends no budget on a title that is already in our database", async () => {
    const ana = await newUser();
    await upload(ana.id, [7]);
    await saveMedia(db, movie(7));
    await setBudgetUsed(ana.id, 300);

    const tmdb = provider([7]);
    const summary = await run(tmdb);

    expect(summary).toMatchObject({ added: 1, dayOver: 0 });
    expect(tmdb.getById).not.toHaveBeenCalled();
    expect(await libraryOf(ana.id)).toBe(1);
  });

  it("lists a title the provider does not know, with the reason, and keeps its unit spent", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);

    await run(provider([1]));

    expect(await rows()).toEqual([
      expect.objectContaining({
        title: "Movie 2",
        state: "skipped",
        reason: "not_found",
      }),
    ]);
    expect(await latestImportProgress(db, ana.id)).toMatchObject({
      total: 2,
      added: 1,
      pending: 0,
      skippedCount: 1,
      skipped: [{ title: "Movie 2", reason: "not_found" }],
    });
    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row?.titleFetchesCount).toBe(2);
  });

  it("gives the unit back when the provider does not answer, waits an hour, and lists it as failed after 3 tries", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);
    const tmdb = provider([1, 2], [2]);

    await run(tmdb);

    expect(await rows()).toEqual([
      expect.objectContaining({
        title: "Movie 2",
        state: "pending",
        attempts: 1,
        waits: true,
        // 50 minutes, not the 15 of the lease nor a whole hour: due at the claim of the next run.
        next_run: true,
      }),
    ]);
    // One unit for the title that was saved; the one that failed went back.
    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row?.titleFetchesCount).toBe(1);

    for (const expected of [2, 3]) {
      await db.execute(sql`UPDATE import_rows SET retry_at = now()`);
      await run(tmdb);
      const [left] = await rows();
      expect(left).toMatchObject({ attempts: expected });
    }
    expect(await rows()).toEqual([
      expect.objectContaining({ state: "skipped", reason: "failed" }),
    ]);
    expect(
      (
        await db
          .select()
          .from(importRows)
          .where(eq(importRows.state, "skipped"))
      )[0]?.entry,
    ).toBeNull();
  });

  it("does not take a title that another run holds (its lease has not ended)", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);

    await run(provider([]));
    // The first run found nothing, so both were listed; make new ones and hold them.
    await upload(ana.id, [3, 4]);
    await db.execute(
      sql`UPDATE import_rows SET retry_at = now() + interval '10 minutes' WHERE state = 'pending'`,
    );

    expect((await run(provider([3, 4]))).taken).toBe(0);
  });

  it("gives nothing to the second of two runs that claim in the same instant (SAG-368)", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3]);
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      const { rows: backend } = await other.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      // The first run has taken the rows and has not committed: the second still reads them as due.
      const first = await claimImportRows(drizzle(other, { schema }));
      const second = claimImportRows(db);
      await waitUntilBlockedBy(db, Number(backend[0]?.pid));
      await other.query("COMMIT");

      expect(first.map((row) => row.title)).toEqual([
        "Movie 1",
        "Movie 2",
        "Movie 3",
      ]);
      expect(await second).toEqual([]);
    } finally {
      other.release();
    }
  });

  it("takes nothing from a suspended or banned account, and keeps its titles for when it is lifted (SAG-368)", async () => {
    const ana = await newUser();
    const luis = await newUser();
    const eva = await newUser();
    await upload(ana.id, [1]);
    await upload(luis.id, [11]);
    await upload(eva.id, [21]);
    const restrict = (userId: string, status: string) =>
      db
        .update(users)
        .set({ moderationStatus: status })
        .where(eq(users.id, userId));
    await restrict(ana.id, "suspended");
    await restrict(luis.id, "banned");

    const tmdb = provider([1, 11, 21]);
    expect((await run(tmdb)).taken).toBe(1);
    expect(await libraryOf(eva.id)).toBe(1);
    expect(tmdb.getById).toHaveBeenCalledTimes(1);
    // Written by hand: the two restricted people keep their title, waiting and due.
    expect(await rows()).toEqual([
      expect.objectContaining({
        user_id: ana.id,
        state: "pending",
        waits: false,
      }),
      expect.objectContaining({
        user_id: luis.id,
        state: "pending",
        waits: false,
      }),
    ]);

    await restrict(ana.id, "active");
    expect((await run(tmdb)).taken).toBe(1);
    expect(await libraryOf(ana.id)).toBe(1);
    expect(await libraryOf(luis.id)).toBe(0);
  });

  it("works the oldest import of a person first", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3, 4]);
    await upload(ana.id, [5]);

    await shortRun(provider([1, 2, 3, 4, 5]), 3);

    const left = await rows();
    // 3 of the first import were done; the second has not been touched.
    expect(left.map((row) => row.title)).toEqual(["Movie 4", "Movie 5"]);
  });

  it("keeps the choice to replace, made at the upload, for an entry the person got meanwhile", async () => {
    const ana = await newUser();
    await upload(ana.id, [1], { replace: true });
    // The title arrives in the library by another way while the import waits.
    const mediaId = await saveMedia(db, movie(1));
    await db
      .insert(libraryEntries)
      .values({ userId: ana.id, mediaId, status: "planned" });

    const summary = await run(provider([1]));

    expect(summary).toMatchObject({ added: 0, replaced: 1 });
    const [entryRow] = await db
      .select()
      .from(libraryEntries)
      .where(eq(libraryEntries.userId, ana.id));
    expect(entryRow).toMatchObject({ status: "completed", score: 8 });
  });

  it("replaces an entry the person has only when the import asked to", async () => {
    const ana = await newUser();
    const held = await saveMedia(db, movie(1));
    await db
      .insert(libraryEntries)
      .values({ userId: ana.id, mediaId: held, status: "planned" });
    // The upload finds the title held, so it is written there; a replace never reaches the queue.
    const result = await upload(ana.id, [1], { replace: true });
    expect(result).toMatchObject({ replaced: 1, queued: 0 });
  });
});

describe("what a run does when something goes wrong (SAG-241 review)", () => {
  it("counts a try only on the entry the database refuses, and writes the others of its turn (SAG-331)", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3]);
    await db.execute(
      sql`UPDATE import_rows SET entry = jsonb_set(entry, '{score}', '7') WHERE title = 'Movie 2'`,
    );
    // Written by hand: a database that refuses one entry (the one with a score of 7), as a
    // constraint would. Both objects are made here and dropped below.
    await db.execute(sql`
      CREATE FUNCTION refuse_entry_for_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused for the test'; END $$
    `);
    await db.execute(sql`
      CREATE TRIGGER refuse_entry_for_test BEFORE INSERT ON library_entries
      FOR EACH ROW WHEN (NEW.score = 7) EXECUTE FUNCTION refuse_entry_for_test()
    `);

    try {
      const summary = await run(provider([1, 2, 3]));

      expect(await libraryOf(ana.id)).toBe(2);
      expect(await rows()).toEqual([
        expect.objectContaining({
          title: "Movie 2",
          state: "pending",
          attempts: 1,
        }),
      ]);
      expect(summary).toMatchObject({ added: 2, retried: 1 });
    } finally {
      await db.execute(
        sql`DROP TRIGGER refuse_entry_for_test ON library_entries`,
      );
      await db.execute(sql`DROP FUNCTION refuse_entry_for_test()`);
    }
  });

  it("does not let one person's failure hold back the others, and counts a try for the failed rows", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await upload(ana.id, [1]);
    await upload(luis.id, [11]);
    // The database refuses every entry written for Ana, as a broken row would.
    await db.execute(sql`
      CREATE FUNCTION refuse_ana() RETURNS trigger AS $$
      BEGIN
        IF NEW.user_id = ${sql.raw(`'${ana.id}'`)}::uuid THEN RAISE EXCEPTION 'refused'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db.execute(
      sql`CREATE TRIGGER refuse_ana BEFORE INSERT ON library_entries
          FOR EACH ROW EXECUTE FUNCTION refuse_ana()`,
    );
    try {
      const summary = await run(provider([1, 11]));
      expect(summary.retried).toBe(1);
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_ana ON library_entries`);
      await db.execute(sql`DROP FUNCTION refuse_ana()`);
    }

    expect(await libraryOf(luis.id)).toBe(1);
    expect(await libraryOf(ana.id)).toBe(0);
    expect(await rows()).toEqual([
      expect.objectContaining({ state: "pending", attempts: 1, waits: true }),
    ]);
  });

  it("does not let an older import that is only waiting hold back a newer one", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    await db.execute(
      sql`UPDATE import_rows SET retry_at = now() + interval '5 hours'`,
    );
    await upload(ana.id, [2]);

    const summary = await run(provider([1, 2]));

    expect(summary).toMatchObject({ taken: 1, added: 1 });
    expect(await libraryOf(ana.id)).toBe(1);
    expect((await rows()).map((row) => row.title)).toEqual(["Movie 1"]);
  });

  it("lists a title as not found, with no second try, when the provider saved it under another id", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    const tmdb = provider([]);
    vi.mocked(tmdb.getById).mockResolvedValue(movie(99));

    await run(tmdb);

    expect(await rows()).toEqual([
      expect.objectContaining({
        state: "skipped",
        reason: "not_found",
        attempts: 0,
      }),
    ]);
  });
});

describe("what the person is told (SAG-241)", () => {
  it("shows the latest import with what waits and the titles that went wrong", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3]);
    await run(provider([1], [2]));

    expect(await latestImportProgress(db, ana.id)).toMatchObject({
      total: 3,
      added: 1,
      // Movie 2 did not answer and waits an hour; Movie 3 is not known.
      pending: 1,
      skippedCount: 1,
      skipped: [{ title: "Movie 3", reason: "not_found" }],
    });
  });

  it("says nothing of another person's import", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await upload(ana.id, [1]);
    expect(await latestImportProgress(db, luis.id)).toBeNull();
  });

  it("lists the titles left out in the upload with their reason", async () => {
    const ana = await newUser();
    const parsed = parseImportFile(
      JSON.stringify({
        schemaVersion: 1,
        libraryEntries: [
          entry(1),
          { title: "No id", status: "completed" },
          { ...entry(2), source: { provider: "mangadex", id: "abc" } },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport({ db, providers: [provider([])] }, ana.id, parsed.value, {
      replace: false,
      locale: "es",
    });

    const progress = await latestImportProgress(db, ana.id);
    expect(progress).toMatchObject({ total: 3, pending: 1, skippedCount: 2 });
    expect(progress?.skipped.map((item) => item.reason).sort()).toEqual([
      "no_source",
      "unsupported_provider",
    ]);
  });
});

describe("the account and the cleanup (SAG-241)", () => {
  it("erases the import of a person with their account, and no batch takes it", async () => {
    const ana = await newUser({ clerkId: "user_import_erase" });
    await upload(ana.id, [1, 2]);

    await eraseAccount(db, "user_import_erase");

    expect(await rows()).toEqual([]);
    expect((await run(provider([1, 2]))).taken).toBe(0);
  });

  it("deletes the imports made more than 30 days ago, and only those", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    await upload(ana.id, [2]);
    await upload(ana.id, [3]);
    // Written by hand: one made 31 days ago goes, one made 29 days ago stays.
    await db.execute(
      sql`UPDATE import_jobs SET created_at = CASE
            WHEN id = (SELECT id FROM import_jobs ORDER BY id LIMIT 1) THEN now() - interval '31 days'
            WHEN id = (SELECT id FROM import_jobs ORDER BY id LIMIT 1 OFFSET 1) THEN now() - interval '29 days'
            ELSE created_at END`,
    );

    expect(await pruneImportJobs(db)).toBe(1);
    expect((await rows()).map((row) => row.title).sort()).toEqual([
      "Movie 2",
      "Movie 3",
    ]);
  });

  it("takes nothing from an account that was erased, even if its rows are still there", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, ana.id));

    expect((await run(provider([1]))).taken).toBe(0);
  });

  it("writes nothing for an account erased after its titles were taken and before the write (SAG-367)", async () => {
    const ana = await newUser({ clerkId: "user_import_midway" });
    await upload(ana.id, [1, 2, 3]);
    const tmdb = provider([1, 2, 3]);
    // The person deletes the account while the run asks the provider for their first title.
    let erased = false;
    vi.mocked(tmdb.getById).mockImplementation(async (externalId) => {
      if (!erased) {
        erased = await eraseAccount(db, "user_import_midway");
      }
      return movie(Number(externalId.split("/")[1]));
    });

    await run(tmdb);

    expect(erased).toBe(true);
    expect(await libraryOf(ana.id)).toBe(0);
    expect(await rows()).toEqual([]);
    expect(await notices(ana.id)).toEqual([]);
  });

  it("writes nothing for an account that is already erased (SAG-367)", async () => {
    const ana = await newUser({ clerkId: "user_import_gone" });
    const mediaId = (await newMedia()).id;
    await eraseAccount(db, "user_import_gone");

    expect(await writeEntries(db, ana.id, [toWrite(mediaId)], false)).toEqual({
      added: 0,
      replaced: 0,
    });
    expect(await libraryOf(ana.id)).toBe(0);
  });

  it("waits for an erasure that has started, and then writes nothing (SAG-367)", async () => {
    const ana = await newUser({ clerkId: "user_import_lock" });
    const mediaId = (await newMedia()).id;
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      const { rows: backend } = await other.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      // The erasure ran and has not committed: any other connection still reads the account alive.
      expect(
        await eraseAccount(drizzle(other, { schema }), "user_import_lock"),
      ).toBe(true);
      const write = writeEntries(db, ana.id, [toWrite(mediaId)], false);
      await waitUntilBlockedBy(db, Number(backend[0]?.pid));
      await other.query("COMMIT");

      expect(await write).toEqual({ added: 0, replaced: 0 });
    } finally {
      other.release();
    }
    expect(await libraryOf(ana.id)).toBe(0);
  });
});

/** One entry to write, with notes: what must never stay in an erased account. */
const toWrite = (mediaId: string): EntryToWrite => ({
  mediaId,
  status: "completed",
  progress: 0,
  progressUnit: null,
  progressTotal: null,
  score: 8,
  startedAt: null,
  finishedAt: null,
  notes: "A private note",
  visibility: "private",
  notifyNewEpisodes: true,
  favoritedAt: null,
  favoriteRank: null,
  viewings: [{ startedOn: null, finishedOn: "2020-01-02", notes: "Again" }],
});

/** Written by hand: what the inbox holds and what the jobs say, not what the code under test returns. */
const notices = async (userId?: string) =>
  (
    await db.execute(
      sql`SELECT n.user_id, n.type, n.payload, n.dedupe_key
          FROM notifications n
          ${userId ? sql`WHERE n.user_id = ${userId}::uuid` : sql``}
          ORDER BY n.created_at, n.id`,
    )
  ).rows;

const jobs = async () =>
  (
    await db.execute(
      sql`SELECT id, user_id, finished_at IS NOT NULL AS finished FROM import_jobs ORDER BY created_at, id`,
    )
  ).rows;

/** Uploads a file that leaves nothing waiting: its only entry is from a source we do not ask. */
async function uploadNothingWaiting(userId: string) {
  const parsed = parseImportFile(
    JSON.stringify({
      schemaVersion: 1,
      libraryEntries: [
        { ...entry(2), source: { provider: "mangadex", id: "abc" } },
      ],
    }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return runImport({ db, providers: [provider([])] }, userId, parsed.value, {
    replace: false,
    locale: "es",
  });
}

describe("the notice when an import finishes (SAG-242)", () => {
  it("tells the owner once, when the last waiting title is resolved, with the titles that came in", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);

    await run(provider([1, 2]));

    const [job] = await jobs();
    expect(job).toMatchObject({ user_id: ana.id, finished: true });
    expect(await notices()).toEqual([
      {
        user_id: ana.id,
        type: "import.finished",
        payload: { jobId: job?.id, imported: 2, problems: 0 },
        dedupe_key: `import:${job?.id}`,
      },
    ]);
  });

  it("says how many could not be imported when the job ends with problems", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3]);

    await run(provider([1, 2]));

    expect(await notices(ana.id)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ imported: 2, problems: 1 }),
      }),
    ]);
  });

  it("counts a title that failed for good after its last try, and the ones left out at the upload", async () => {
    const ana = await newUser();
    const parsed = parseImportFile(
      JSON.stringify({
        schemaVersion: 1,
        libraryEntries: [
          entry(1),
          entry(2),
          { title: "No id", status: "completed" },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport({ db, providers: [provider([])] }, ana.id, parsed.value, {
      replace: false,
      locale: "es",
    });
    const tmdb = provider([1, 2], [2]);

    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await notices()).toEqual([]);
      await run(tmdb);
      // Written by hand: the hour of waiting has passed.
      await db.execute(sql`UPDATE import_rows SET retry_at = now()`);
    }

    expect(await notices(ana.id)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ imported: 1, problems: 2 }),
      }),
    ]);
  });

  it("says nothing while a title of the job still waits", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2, 3, 4]);

    await shortRun(provider([1, 2, 3, 4]), 3);
    expect(await notices()).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ finished: false }),
    ]);

    await run(provider([4]));
    expect(await notices()).toHaveLength(1);
  });

  it("says nothing while the rest of the job is held until tomorrow", async () => {
    const ana = await newUser();
    await setBudgetUsed(ana.id, 299);
    await upload(ana.id, [1, 2, 3]);

    await run(provider([1, 2, 3]));

    expect(await notices()).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ finished: false }),
    ]);
  });

  it("does not tell twice when the work of a run is repeated", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    await run(provider([]));
    expect(await notices()).toHaveLength(1);

    // Written by hand: the job lost its mark and the same result is written back again.
    await db.execute(sql`UPDATE import_jobs SET finished_at = NULL`);
    const [left] = (await db.execute(sql`SELECT id FROM import_rows`)).rows;
    await finishImportRows(db, {
      done: [],
      skipped: [{ id: String(left?.id), reason: "not_found" }],
      retry: [],
      counts: [],
    });

    expect(await notices()).toHaveLength(1);
    expect(await jobs()).toEqual([expect.objectContaining({ finished: true })]);
  });

  it("counts a title once when the same result is written back after the job lost its mark and its notice", async () => {
    const ana = await newUser();
    await upload(ana.id, [1, 2]);
    await run(provider([1]));
    const [left] = (await db.execute(sql`SELECT id FROM import_rows`)).rows;
    await db.execute(sql`UPDATE import_jobs SET finished_at = NULL`);
    await db.execute(sql`DELETE FROM notifications`);

    await finishImportRows(db, {
      done: [],
      skipped: [{ id: String(left?.id), reason: "not_found" }],
      retry: [],
      counts: [],
    });

    expect(await notices(ana.id)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ imported: 1, problems: 1 }),
      }),
    ]);
  });

  it("tells only the owner of the job that ended", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await upload(ana.id, [1]);
    await upload(luis.id, [11, 12, 13, 14]);

    // 6 rows between 2 people are 3 each, so one of Luis's 4 still waits.
    await shortRun(provider([1, 11, 12, 13, 14]), 6);

    expect(await notices(ana.id)).toHaveLength(1);
    expect(await notices(luis.id)).toEqual([]);
  });

  it("sends no notice for an upload that leaves nothing waiting, and marks the job finished", async () => {
    const ana = await newUser();
    await uploadNothingWaiting(ana.id);

    expect(await jobs()).toEqual([expect.objectContaining({ finished: true })]);
    await run(provider([]));
    expect(await notices()).toEqual([]);
  });

  it("is erased with the account", async () => {
    const ana = await newUser({ clerkId: "user_notice_erase" });
    await upload(ana.id, [1]);
    await run(provider([1]));
    expect(await notices(ana.id)).toHaveLength(1);

    await eraseAccount(db, "user_notice_erase");

    expect(await notices(ana.id)).toEqual([]);
  });
});

describe("the titles that did not come in, a page at a time (SAG-242)", () => {
  it("lists every one of them, in the order of the file, and the page past the end is empty", async () => {
    const ana = await newUser();
    const total = skippedShown * 2 + 20;
    const parsed = parseImportFile(
      JSON.stringify({
        schemaVersion: 1,
        libraryEntries: Array.from({ length: total }, (_, i) => ({
          ...entry(i + 1),
          source: { provider: "mangadex", id: `id${i + 1}` },
        })),
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport({ db, providers: [provider([])] }, ana.id, parsed.value, {
      replace: false,
      locale: "es",
    });

    const titles = async (page: number) =>
      (await latestImportProgress(db, ana.id, page))?.skipped.map(
        (item) => item.title,
      );
    const first = await titles(1);
    const second = await titles(2);
    const third = await titles(3);

    expect(first).toHaveLength(50);
    expect(second).toHaveLength(50);
    expect(third).toHaveLength(20);
    expect(first?.[0]).toBe("Movie 1");
    expect(second?.[0]).toBe("Movie 51");
    expect(third?.[19]).toBe("Movie 120");
    expect(await titles(4)).toEqual([]);
    expect((await latestImportProgress(db, ana.id, 1))?.skippedCount).toBe(120);
  });
});

/** The units of today's budget of new titles a person has used. */
const unitsUsed = async (userId: string) =>
  (
    await db
      .select({ used: users.titleFetchesCount })
      .from(users)
      .where(eq(users.id, userId))
  )[0]?.used;

// No source: the file text leaves out a key that is undefined.
const wanted = (n: number) => ({
  ...entry(n),
  source: undefined,
  match: { kind: "tv", title: `Name ${n}`, year: 2015 },
});

/** Uploads these movies, then these entries that have only a name and a year. */
async function uploadWithMatches(
  userId: string,
  numbers: number[],
  matches: number[],
) {
  const parsed = parseImportFile(
    JSON.stringify({
      schemaVersion: 1,
      libraryEntries: [...numbers.map(entry), ...matches.map(wanted)],
    }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return runImport({ db, providers: [provider([])] }, userId, parsed.value, {
    replace: false,
    locale: "es",
  });
}

describe("a title looked up by name and year in the queue (SAG-243)", () => {
  it("takes one place of a run, like a title with an id (SAG-331)", async () => {
    const ana = await newUser();
    const luis = await newUser();
    await uploadWithMatches(ana.id, [1], [90, 91]);
    await upload(luis.id, [11, 12, 13]);

    const tmdb = {
      ...provider([1, 11, 12, 13, 90, 91]),
      matchByName: vi.fn(async (request: { title: string }) =>
        request.title === "Name 90" ? "movie/90" : "movie/91",
      ),
    };
    const summary = await processImportBatch(
      { db, providers: [tmdb] },
      { limits: { rowsPerRun: 6, peoplePerRun: 6 } },
    );

    // Written by hand: 3 each, and Ana's 3 are her movie and her two lookups.
    expect(summary.taken).toBe(6);
    expect(tmdb.matchByName).toHaveBeenCalledTimes(2);
    expect(await libraryOf(ana.id)).toBe(3);
    expect(await libraryOf(luis.id)).toBe(3);
  });

  it("saves the title that was found, and spends one unit of the budget on it", async () => {
    const ana = await newUser();
    await uploadWithMatches(ana.id, [], [90]);

    const tmdb = {
      ...provider([90]),
      matchByName: vi.fn(async () => "movie/90"),
    };
    await run(tmdb);

    expect(tmdb.getById).toHaveBeenCalledWith("movie/90", expect.anything());
    expect(await libraryOf(ana.id)).toBe(1);
    expect(await rows()).toEqual([]);
    // Written by hand: one unit for the lookup and the save together, not two.
    expect(await unitsUsed(ana.id)).toBe(1);
  });

  it("asks no provider for a name once the day of the person is over, and holds it until tomorrow (SAG-368)", async () => {
    const ana = await newUser();
    await setBudgetUsed(ana.id, 299);
    await uploadWithMatches(ana.id, [], [90, 91, 92]);

    const tmdb = { ...provider([]), matchByName: vi.fn(async () => null) };
    const summary = await run(tmdb);

    // Written by hand: one unit was left, so one name was asked and the other two wait.
    expect(tmdb.matchByName).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ taken: 3, skipped: 1, dayOver: 1 });
    expect(await unitsUsed(ana.id)).toBe(300);
    expect(await rows()).toEqual([
      expect.objectContaining({ state: "skipped", reason: "no_source" }),
      expect.objectContaining({ state: "pending", until_midnight: true }),
      expect.objectContaining({ state: "pending", until_midnight: true }),
    ]);
  });

  it("gives the unit of a lookup back when the provider does not answer", async () => {
    const ana = await newUser();
    await uploadWithMatches(ana.id, [], [90]);

    const tmdb = {
      ...provider([]),
      matchByName: vi.fn(async () => {
        throw new Error("down");
      }),
    };
    await run(tmdb);

    expect(await unitsUsed(ana.id)).toBe(0);
    expect(await rows()).toEqual([
      expect.objectContaining({
        state: "pending",
        attempts: 1,
        next_run: true,
      }),
    ]);
  });

  it("lists a title no series fits as having no catalog id, with the unit of its lookup spent (SAG-368)", async () => {
    const ana = await newUser();
    await uploadWithMatches(ana.id, [], [90]);

    const tmdb = { ...provider([]), matchByName: vi.fn(async () => null) };
    await run(tmdb);

    expect(tmdb.getById).not.toHaveBeenCalled();
    expect(await rows()).toEqual([
      expect.objectContaining({ state: "skipped", reason: "no_source" }),
    ]);
    // The provider was asked and answered, like for a title it does not know.
    expect(await unitsUsed(ana.id)).toBe(1);
  });
});

describe("a book or a manga looked up by name in the queue (SAG-297)", () => {
  it("takes one place for each lookup, as a title with an id does", async () => {
    const ana = await newUser();
    const luis = await newUser();
    const parsed = parseImportFile(
      JSON.stringify({
        schemaVersion: 1,
        libraryEntries: [1989, 1990, 1991].map((year) => ({
          ...entry(year),
          source: undefined,
          match: { kind: "manga", title: `Manga ${year}`, year },
        })),
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport({ db, providers: [provider([])] }, ana.id, parsed.value, {
      replace: false,
      locale: "es",
    });
    await upload(luis.id, [11, 12]);

    const mangadex = {
      ...provider([]),
      id: "mangadex" as const,
      matchByName: vi.fn(async () => null),
    };
    const summary = await processImportBatch({
      db,
      providers: [provider([11, 12]), mangadex],
    });

    expect(summary.taken).toBe(5);
    expect(mangadex.matchByName).toHaveBeenCalledTimes(3);
    expect(await libraryOf(luis.id)).toBe(2);
  });
});

describe("what one person may have waiting (SAG-368)", () => {
  const counts = async () =>
    (
      await db.execute(
        sql`SELECT (SELECT count(*)::int FROM import_jobs) AS jobs,
                   (SELECT count(*)::int FROM import_rows) AS rows,
                   (SELECT count(*)::int FROM library_entries) AS entries`,
      )
    ).rows[0];
  const numbers = (from: number, length: number) =>
    Array.from({ length }, (_, index) => from + index);

  it("refuses the second of two uploads that together pass the cap, and writes nothing of it", async () => {
    const ana = await newUser();
    // A title we hold: the second file would write it to the library at once.
    await saveMedia(db, movie(900_001));
    expect(
      await upload(ana.id, numbers(1, maxWaitingTitles - 1)),
    ).toMatchObject({ queued: maxWaitingTitles - 1 });

    const second = await upload(ana.id, [900_001, 900_002, 900_003]);

    expect(second).toBe("queue_full");
    // Written by hand: the first job and its rows, and nothing else, not even the title we hold.
    expect(await counts()).toEqual({
      jobs: 1,
      rows: maxWaitingTitles - 1,
      entries: 0,
    });
  });

  it("takes an upload that fills the cap exactly, and counts only the titles that wait", async () => {
    const ana = await newUser();
    const luis = await newUser();
    // Another person's waiting titles are not hers, and neither are her titles left out.
    await upload(luis.id, numbers(1, 50));
    const parsed = parseImportFile(
      JSON.stringify({
        schemaVersion: 1,
        libraryEntries: numbers(1, 40).map((n) => ({
          ...entry(n),
          source: { provider: "mangadex", id: `id${n}` },
        })),
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport({ db, providers: [provider([])] }, ana.id, parsed.value, {
      replace: false,
      locale: "es",
    });
    await upload(ana.id, numbers(1000, maxWaitingTitles - 2));

    expect(await upload(ana.id, [1, 2])).toMatchObject({ queued: 2 });
    expect(await upload(ana.id, [3])).toBe("queue_full");
    // A file with nothing to wait for is still taken.
    await saveMedia(db, movie(900_001));
    expect(await upload(ana.id, [900_001])).toMatchObject({ added: 1 });
  });

  it("asks again in the statement that queues, so an upload that skipped the question adds nothing", async () => {
    const ana = await newUser();
    await upload(ana.id, numbers(1, maxWaitingTitles));
    const before = await counts();
    const job = {
      replace: false,
      keepVisibility: false,
      locale: "es" as const,
      total: 1,
      written: { added: 0, replaced: 0, kept: 0 },
      pending: [{ position: 0, title: "One more", entry: entry(999_999) }],
      skipped: [],
    };

    expect(await hasRoomInQueue(db, ana.id, 1)).toBe(false);
    expect(await enqueueImport(db, ana.id, job)).toBeNull();
    expect(await counts()).toEqual(before);

    // With nothing to wait for it still fits, also once she is over the cap (an import from
    // before the cap existed), and for another person it all fits.
    expect(await hasRoomInQueue(db, ana.id, 0)).toBe(true);
    await db.execute(
      sql`INSERT INTO import_rows (job_id, position, title, state, entry)
          SELECT id, ${maxWaitingTitles}::int, 'From before the cap', 'pending', '{}'::jsonb
          FROM import_jobs`,
    );
    expect(await hasRoomInQueue(db, ana.id, 0)).toBe(true);
    await saveMedia(db, movie(900_001));
    expect(await upload(ana.id, [900_001])).toMatchObject({ added: 1 });
    expect(await enqueueImport(db, (await newUser()).id, job)).toEqual(
      expect.any(String),
    );
  });
});

describe("the imports of a day, one at a time (SAG-368)", () => {
  const counts = async () =>
    (
      await db.execute(
        sql`SELECT (SELECT count(*)::int FROM import_jobs) AS jobs,
                   (SELECT count(*)::int FROM import_rows) AS rows,
                   (SELECT count(*)::int FROM library_entries) AS entries`,
      )
    ).rows[0];
  /** The counter and the hold of a person, as the database has them now. */
  const stateOf = async (userId: string) =>
    (
      await db.execute(
        sql`SELECT imports_count AS count,
                   imports_day = (now() AT TIME ZONE 'utc')::date AS today,
                   import_busy_until IS NULL AS free,
                   import_busy_until > now() + interval '50 seconds'
                     AND import_busy_until <= now() + interval '60 seconds' AS held_a_minute
            FROM users WHERE id = ${userId}::uuid`,
      )
    ).rows[0];
  const setImports = (userId: string, day: unknown, count: number) =>
    db
      .update(users)
      .set({ importsDay: day as string, importsCount: count })
      .where(eq(users.id, userId));
  const utcToday = sql`(now() AT TIME ZONE 'utc')::date`;
  const aHold = { hold: expect.any(String) };
  /** Starts an import that must start, and gives its hold. */
  async function started(userId: string, on: typeof db = db) {
    const start = await startImport(on, userId);
    if (typeof start === "string") throw new Error(`Not started: ${start}`);
    return start.hold;
  }
  /** What a second import of the person does to the hold: the first one's minute has run out. */
  const runOut = (userId: string) =>
    db.execute(
      sql`UPDATE users SET import_busy_until = now() - interval '1 second' WHERE id = ${userId}::uuid`,
    );
  const jobOf = (n: number) => ({
    replace: false,
    keepVisibility: false,
    locale: "es" as const,
    total: 1,
    written: { added: 0, replaced: 0, kept: 0 },
    pending: [{ position: 0, title: "One", entry: entry(n) }],
    skipped: [],
  });

  it("has the limit the owner chose", () => {
    expect(importsPerDay).toBe(10);
  });

  it("takes the tenth import of a day and refuses the eleventh, with nothing written", async () => {
    const ana = await newUser();
    await saveMedia(db, movie(900_001));
    await setImports(ana.id, utcToday, importsPerDay - 1);

    expect(await upload(ana.id, [1])).toMatchObject({ queued: 1 });
    expect(await stateOf(ana.id)).toMatchObject({ count: 10, free: true });
    const before = await counts();

    // A file of a title we hold would be written at once: it is refused like any other.
    expect(await upload(ana.id, [900_001, 2])).toBe("day_limit");
    expect(await counts()).toEqual(before);
    expect(await stateOf(ana.id)).toMatchObject({ count: 10, free: true });
    // The day of one person is not the day of another.
    expect(await upload((await newUser()).id, [1])).toMatchObject({
      queued: 1,
    });
  });

  it("starts the count again on a new UTC day", async () => {
    const ana = await newUser();
    await setImports(ana.id, "2026-01-01", importsPerDay);

    expect(await upload(ana.id, [1])).toMatchObject({ queued: 1 });
    expect(await stateOf(ana.id)).toMatchObject({ count: 1, today: true });
  });

  it("holds the person for a minute from the start, and counts the import", async () => {
    const ana = await newUser();

    expect(await startImport(db, ana.id)).toEqual(aHold);
    expect(await stateOf(ana.id)).toEqual({
      count: 1,
      today: true,
      free: false,
      held_a_minute: true,
    });
  });

  it("refuses an import sent while another of the person is being written, and takes nothing for it", async () => {
    const ana = await newUser();
    await saveMedia(db, movie(900_001));
    await started(ana.id);

    expect(await upload(ana.id, [900_001, 2])).toBe("busy");
    // Written by hand: the one import that started, still held, and nothing of the file.
    expect(await stateOf(ana.id)).toMatchObject({ count: 1, free: false });
    expect(await counts()).toEqual({ jobs: 0, rows: 0, entries: 0 });
    // Another person is not held.
    expect(await startImport(db, (await newUser()).id)).toEqual(aHold);
  });

  it("takes an import once the hold of one that died has run out", async () => {
    const ana = await newUser();
    await started(ana.id);
    await runOut(ana.id);

    expect(await upload(ana.id, [1])).toMatchObject({ queued: 1 });
    expect(await stateOf(ana.id)).toMatchObject({ count: 2, free: true });
  });

  it("starts only one of two imports sent in the same instant", async () => {
    const ana = await newUser();
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      const { rows: backend } = await other.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      // The first import has started and has not committed: the second still reads her as free.
      const first = await startImport(drizzle(other, { schema }), ana.id);
      const second = startImport(db, ana.id);
      await waitUntilBlockedBy(db, Number(backend[0]?.pid));
      await other.query("COMMIT");

      expect(first).toEqual(aHold);
      expect(await second).toBe("busy");
      expect(await stateOf(ana.id)).toMatchObject({ count: 1, free: false });
    } finally {
      other.release();
    }
  });

  it("says the day is spent, not that she is busy, when both are true", async () => {
    const ana = await newUser();
    await setImports(ana.id, utcToday, importsPerDay);
    await db.execute(
      sql`UPDATE users SET import_busy_until = now() + interval '30 seconds' WHERE id = ${ana.id}::uuid`,
    );

    expect(await startImport(db, ana.id)).toBe("limit");
    expect(await stateOf(ana.id)).toMatchObject({ count: 10, free: false });
  });

  it("starts nothing for an account that was erased or does not exist", async () => {
    const ana = await newUser();
    await eraseAccount(db, ana.clerkId);

    expect(await startImport(db, ana.id)).toBe("gone");
    expect(await startImport(db, "00000000-0000-7000-8000-000000000000")).toBe(
      "gone",
    );
    expect(await stateOf(ana.id)).toMatchObject({ count: 0, free: true });
  });

  it("gives the import of the day back, and lets the person go, when the file did not fit", async () => {
    const ana = await newUser();
    const numbers = Array.from(
      { length: maxWaitingTitles },
      (_, index) => index + 1,
    );
    await upload(ana.id, numbers);

    expect(await upload(ana.id, [900_002])).toBe("queue_full");
    // Written by hand: the first import counts, the refused one does not.
    expect(await stateOf(ana.id)).toMatchObject({ count: 1, free: true });
  });

  it("lets the person go in the statement that queues, also when it queues nothing", async () => {
    const ana = await newUser();
    const first = await started(ana.id);
    expect(await enqueueImport(db, ana.id, jobOf(1), first)).toEqual(
      expect.any(String),
    );
    expect(await stateOf(ana.id)).toMatchObject({ count: 1, free: true });

    await db.execute(
      sql`INSERT INTO import_rows (job_id, position, title, state, entry)
          SELECT id, n, 'Filler', 'pending', '{}'::jsonb
          FROM import_jobs, generate_series(1, ${maxWaitingTitles}::int) AS n`,
    );
    const luis = await newUser();
    const second = await started(ana.id);
    await started(luis.id);
    expect(await enqueueImport(db, ana.id, jobOf(2), second)).toBeNull();
    expect(await stateOf(ana.id)).toMatchObject({ count: 2, free: true });
    // Only the person of the import is let go.
    expect(await stateOf(luis.id)).toMatchObject({ free: false });
  });

  it("does not let go the next import of the person when one that outlived its hold ends", async () => {
    const ana = await newUser();
    const slow = await started(ana.id);
    await runOut(ana.id);
    // The next import of the person holds her now.
    await started(ana.id);

    // The slow one queues at last, with no hold given, or is cancelled: the hold is not its own.
    expect(await enqueueImport(db, ana.id, jobOf(1), slow)).toEqual(
      expect.any(String),
    );
    expect(await stateOf(ana.id)).toMatchObject({ count: 2, free: false });
    await enqueueImport(db, ana.id, jobOf(2));
    expect(await stateOf(ana.id)).toMatchObject({ count: 2, free: false });
    await cancelImport(db, ana.id, slow, true);
    expect(await stateOf(ana.id)).toMatchObject({ count: 2, free: false });
    // So a third one sent now is still refused.
    expect(await startImport(db, ana.id)).toBe("busy");
  });

  it("gives back one import, never under zero, only on its day and only to its person", async () => {
    const ana = await newUser();
    const luis = await newUser();
    const hers = await started(ana.id);
    const his = await started(luis.id);

    await cancelImport(db, ana.id, hers, true);
    expect(await stateOf(ana.id)).toMatchObject({ count: 0, free: true });
    expect(await stateOf(luis.id)).toMatchObject({ count: 1, free: false });

    const again = await started(ana.id);
    await setImports(ana.id, utcToday, 0);
    await cancelImport(db, ana.id, again, true);
    expect(await stateOf(ana.id)).toMatchObject({ count: 0, free: true });

    // A count of another day is not of this import.
    await setImports(luis.id, "2026-01-01", 7);
    await cancelImport(db, luis.id, his, true);
    expect(await stateOf(luis.id)).toMatchObject({ count: 7, free: true });
  });

  it("lets the person go and keeps the import counted when asked for no refund", async () => {
    const ana = await newUser();
    const hold = await started(ana.id);

    await cancelImport(db, ana.id, hold, false);

    expect(await stateOf(ana.id)).toMatchObject({ count: 1, free: true });
  });

  it("starts nothing for an account whose erasure commits while the start waits", async () => {
    const ana = await newUser();
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      const { rows: backend } = await other.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      // The erasure has started and has not committed: the start still reads the account as alive.
      await eraseAccount(drizzle(other, { schema }), ana.clerkId);
      const start = startImport(db, ana.id);
      await waitUntilBlockedBy(db, Number(backend[0]?.pid));
      await other.query("COMMIT");

      expect(await start).toBe("busy");
      expect(await stateOf(ana.id)).toEqual({
        count: 0,
        today: null,
        free: true,
        held_a_minute: null,
      });
    } finally {
      other.release();
    }
  });

  it("starts the counter, the hold and the turn again when the account is erased", async () => {
    const ana = await newUser();
    await upload(ana.id, [1]);
    await run(provider([1]));
    await started(ana.id);

    await eraseAccount(db, ana.clerkId);

    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect({
      importsDay: row?.importsDay,
      importsCount: row?.importsCount,
      importBusyUntil: row?.importBusyUntil,
      importServedAt: row?.importServedAt,
    }).toEqual({
      importsDay: null,
      importsCount: 0,
      importBusyUntil: null,
      importServedAt: null,
    });
  });
});

describe("the turn of the people who wait (SAG-368)", () => {
  /** A run of 6 rows from at most 6 people: one title each when 6 or more wait. */
  const turn = (tmdb: MediaProvider) =>
    processImportBatch(
      { db, providers: [tmdb] },
      { limits: { rowsPerRun: 6, peoplePerRun: 6 } },
    );

  it("serves first the people it served least recently, so a seventh person gets a turn", async () => {
    const people: { id: string }[] = [];
    const known: number[] = [];
    for (let index = 0; index < 7; index++) {
      const person = await newUser();
      const numbers = [index * 10 + 1, index * 10 + 2, index * 10 + 3];
      await upload(person.id, numbers);
      people.push(person);
      known.push(...numbers);
    }
    const library = () => Promise.all(people.map(({ id }) => libraryOf(id)));

    // Written by hand. Nobody was served yet: the six oldest imports, one title each.
    expect((await turn(provider(known))).taken).toBe(6);
    expect(await library()).toEqual([1, 1, 1, 1, 1, 1, 0]);
    // The seventh was never served, so she is first; the other five places go to the oldest
    // imports of the six served together, and the sixth person waits.
    expect((await turn(provider(known))).taken).toBe(6);
    expect(await library()).toEqual([2, 2, 2, 2, 2, 1, 1]);
    // The sixth is now the one served longest ago; the seventh, the newest of the rest, waits.
    expect((await turn(provider(known))).taken).toBe(6);
    expect(await library()).toEqual([3, 3, 3, 3, 3, 2, 1]);
  });

  it("writes the time only on the people it took titles from", async () => {
    const ana = await newUser();
    const luis = await newUser();
    const eva = await newUser();
    await upload(ana.id, [1]);
    await upload(luis.id, [2]);
    // Eva waits too, but a run of one person does not reach her.
    await upload(eva.id, [3]);

    await processImportBatch(
      { db, providers: [provider([1, 2, 3])] },
      { limits: { rowsPerRun: 2, peoplePerRun: 2 } },
    );

    const { rows: served } = await db.execute(
      sql`SELECT id, import_served_at > now() - interval '1 minute'
                     AND import_served_at <= now() + interval '5 seconds' AS now
          FROM users ORDER BY created_at, id`,
    );
    expect(served).toEqual([
      { id: ana.id, now: true },
      { id: luis.id, now: true },
      { id: eva.id, now: null },
    ]);
  });
});
