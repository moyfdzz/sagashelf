import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { exportAccount } from "../server/account/export";
import { eraseAccount } from "../server/db/erase-user";
import {
  addEntry,
  getEntry,
  setEntryNotifyNewEpisodes,
} from "../server/db/library";
import { saveMedia, saveParts } from "../server/db/media-store";
import {
  libraryEntries,
  libraryViewings,
  mediaItems,
} from "../server/db/schema";
import { addViewing, listViewings } from "../server/db/viewings";
import { previewImport, runImport } from "../server/library/import";
import { parseImportFile } from "../server/library/import-file";
import type { EntryState } from "../server/library/rules";
import type { MediaProvider, NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";
import { factories, setEntry } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

const movie = (id: number, title = `Movie ${id}`): NormalizedMedia => ({
  type: "movie",
  title,
  originalTitle: null,
  year: 2014,
  synopsis: {},
  imageUrl: null,
  status: "finished",
  popularity: 1,
  externalId: { provider: "tmdb", id: `movie/${id}` },
});

const series = (id: number): NormalizedMedia => ({
  ...movie(id, `Series ${id}`),
  type: "series",
  externalId: { provider: "tmdb", id: `tv/${id}` },
});

/** A provider that knows these titles; the others are "not found". */
function provider(known: NormalizedMedia[] = []): MediaProvider {
  return {
    id: "tmdb",
    capabilities: { types: ["movie", "series"], parts: false, trending: false },
    attribution: {
      name: "TMDB",
      url: "https://www.themoviedb.org",
      notice: "",
    },
    search: vi.fn(),
    getById: vi.fn(
      async (externalId: string) =>
        known.find((item) => item.externalId.id === externalId) ?? null,
    ),
    getParts: vi.fn(async () => []),
  };
}

const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
  title: `Title ${id}`,
  source: { provider: "tmdb", id },
  status: "completed",
  progress: 0,
  progressUnit: null,
  progressTotal: null,
  score: 9,
  startedAt: "2026-01-01",
  finishedAt: "2026-01-02",
  notes: "Muy buena",
  viewings: [],
  ...overrides,
});

function fileOf(entries: unknown[]) {
  const result = parseImportFile(
    JSON.stringify({ schemaVersion: 1, libraryEntries: entries }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** The result of an import that was taken: a refusal (too many titles waiting) fails the test. */
function taken<T>(result: T | "queue_full" | "day_limit" | "busy"): T {
  if (typeof result === "string") throw new Error("The import was refused");
  return result;
}

const run = (
  userId: string,
  entries: unknown[],
  options: {
    replace?: boolean;
    keepVisibility?: boolean;
    providers?: MediaProvider[];
  } = {},
) =>
  runImport(
    {
      db,
      providers: options.providers ?? [provider()],
    },
    userId,
    fileOf(entries),
    {
      replace: options.replace ?? false,
      keepVisibility: options.keepVisibility,
      locale: "es",
    },
  );

describe("importing the progress of a book", () => {
  const book = (id: number): NormalizedMedia => ({
    ...movie(id, `Book ${id}`),
    type: "book",
  });

  it("keeps the unit and the total, and writes them again when replacing", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, book(1));
    const read = {
      status: "in_progress",
      progress: 120,
      progressUnit: "pages",
      progressTotal: 320,
      finishedAt: null,
    };

    await run(ana.id, [entry("movie/1", read)], {
      providers: [provider([book(1)])],
    });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      progress: 120,
      progressUnit: "pages",
      progressTotal: 320,
    });

    await run(ana.id, [entry("movie/1", { ...read, progressTotal: 400 })], {
      replace: true,
      providers: [provider([book(1)])],
    });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      progressTotal: 400,
    });
  });

  it("reads an entry from an older file, without a unit, as pages", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, book(2));
    const { progressUnit, progressTotal, ...older } = entry("movie/2", {
      status: "in_progress",
      progress: 40,
      finishedAt: null,
    });
    void progressUnit;
    void progressTotal;

    await run(ana.id, [older], { providers: [provider([book(2)])] });

    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      progress: 40,
      progressUnit: "pages",
      progressTotal: null,
    });
  });
});

describe("importing titles we already hold", () => {
  it("adds the entries with their fields and viewings, private by default", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, movie(1));

    const result = await run(ana.id, [
      {
        ...entry("movie/1"),
        visibility: "public",
        viewings: [
          { startedOn: "2025-05-01", finishedOn: "2025-05-03", notes: "Cine" },
        ],
      },
    ]);

    expect(result).toMatchObject({
      added: 1,
      replaced: 0,
      kept: 0,
      skipped: [],
    });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      status: "completed",
      score: 9,
      startedAt: "2026-01-01",
      finishedAt: "2026-01-02",
      notes: "Muy buena",
      visibility: "private",
    });
    expect(await listViewings(db, ana.id, media)).toEqual([
      expect.objectContaining({
        startedOn: "2025-05-01",
        finishedOn: "2025-05-03",
        notes: "Cine",
      }),
    ]);
  });

  it("writes the whole file when it holds dates Postgres cannot store (SAG-274)", async () => {
    const ana = await newUser();
    const oldest = await saveMedia(db, movie(1));
    const offset = await saveMedia(db, movie(2));
    const fraction = await saveMedia(db, movie(3));
    await saveMedia(db, movie(4));
    const finished = { startedAt: null, finishedAt: null };

    const result = await run(ana.id, [
      // The lowest values taken are written.
      entry("movie/1", {
        startedAt: "0001-01-01",
        finishedAt: "0001-01-01",
        favoritedAt: "2000-01-01T00:00:00Z",
        viewings: [
          { startedOn: "0000-01-01", finishedOn: "0001-01-01", notes: null },
        ],
      }),
      // Postgres refuses these two times as they are written.
      entry("movie/2", {
        ...finished,
        favoritedAt: "2020-01-01T00:00:00+23:00",
      }),
      entry("movie/3", {
        ...finished,
        favoritedAt: `2020-01-01T00:00:00.${"1".repeat(200)}Z`,
      }),
      // This entry alone is left out.
      entry("movie/4", { ...finished, startedAt: "0000-06-15" }),
    ]);

    expect(result).toMatchObject({
      added: 3,
      skipped: [{ title: "Title movie/4", reason: "invalid" }],
    });
    const { rows } = await db.execute(sql`
      SELECT media_id, started_at::text AS started, finished_at::text AS finished,
             (favorited_at AT TIME ZONE 'UTC')::text AS favorited
      FROM library_entries WHERE user_id = ${ana.id}::uuid
      ORDER BY media_id`);
    expect(rows).toEqual([
      {
        media_id: oldest,
        started: "0001-01-01",
        finished: "0001-01-01",
        favorited: "2000-01-01 00:00:00",
      },
      {
        media_id: offset,
        started: null,
        finished: null,
        favorited: "2019-12-31 01:00:00",
      },
      {
        media_id: fraction,
        started: null,
        finished: null,
        favorited: "2020-01-01 00:00:00.111",
      },
    ]);
    expect(await listViewings(db, ana.id, oldest)).toEqual([
      expect.objectContaining({ startedOn: null, finishedOn: "0001-01-01" }),
    ]);
    // The app reads the lowest time back as it was written, so the next export keeps it.
    const exported = JSON.stringify(await exportAccount(db, ana.id));
    expect(exported).toContain('"favoritedAt":"2000-01-01T00:00:00.000Z"');
    expect(exported).toContain('"startedAt":"0001-01-01"');
  });

  it("gives a new entry the visibility of the file only when the person keeps it", async () => {
    const ana = await newUser();
    const beto = await newUser();
    const medias = await Promise.all(
      [1, 2, 3].map((n) => saveMedia(db, movie(n))),
    );
    const file = [
      entry("movie/1", { visibility: "public" }),
      entry("movie/2", { visibility: "friends" }),
      entry("movie/3", { visibility: "private" }),
    ];
    const visibilities = async (userId: string) =>
      Promise.all(
        medias.map(
          async (media) =>
            (await getEntry(db, userId, media, "es"))?.visibility,
        ),
      );

    await run(ana.id, file);
    await run(beto.id, file, { keepVisibility: true });

    expect(await visibilities(ana.id)).toEqual([
      "private",
      "private",
      "private",
    ]);
    expect(await visibilities(beto.id)).toEqual([
      "public",
      "friends",
      "private",
    ]);
  });

  it("never changes the visibility of an entry the person already has, even replacing it", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, movie(1));
    await addEntry(db, ana.id, media);
    await setEntry(db, ana.id, media, {
      status: "in_progress",
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      score: 3,
      startedAt: null,
      finishedAt: null,
      notes: null,
      visibility: "private",
    } satisfies EntryState);

    const result = await run(
      ana.id,
      [entry("movie/1", { visibility: "public" })],
      { replace: true, keepVisibility: true },
    );

    expect(result).toMatchObject({ added: 0, replaced: 1 });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      score: 9,
      visibility: "private",
    });
  });

  it("keeps an entry the person already has, unless they ask to replace it", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, movie(1));
    await addEntry(db, ana.id, media);
    await setEntry(db, ana.id, media, {
      status: "in_progress",
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      score: 3,
      startedAt: "2026-03-01",
      finishedAt: null,
      notes: "mine",
      visibility: "friends",
    } satisfies EntryState);
    await addViewing(db, ana.id, media, {
      startedOn: null,
      finishedOn: "2020-01-01",
      notes: "old",
    });

    const kept = await run(ana.id, [entry("movie/1")]);
    expect(kept).toMatchObject({ added: 0, replaced: 0, kept: 1 });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      score: 3,
      notes: "mine",
    });

    const replaced = await run(
      ana.id,
      [
        entry("movie/1", {
          viewings: [
            { startedOn: null, finishedOn: "2024-02-02", notes: null },
          ],
        }),
      ],
      { replace: true },
    );
    expect(replaced).toMatchObject({ added: 0, replaced: 1, kept: 0 });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      status: "completed",
      score: 9,
      notes: "Muy buena",
      // An existing entry keeps the visibility its owner chose.
      visibility: "friends",
    });
    expect(await listViewings(db, ana.id, media)).toEqual([
      expect.objectContaining({ finishedOn: "2024-02-02" }),
    ]);
  });

  it("only touches the library of the person who imports", async () => {
    const ana = await newUser();
    const beto = await newUser();
    const media = await saveMedia(db, movie(1));
    await addEntry(db, beto.id, media);
    await setEntry(db, beto.id, media, {
      status: "dropped",
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      score: 2,
      startedAt: null,
      finishedAt: null,
      notes: "de Beto",
      visibility: "private",
    });

    await run(ana.id, [entry("movie/1")], { replace: true });

    expect(await getEntry(db, beto.id, media, "es")).toMatchObject({
      status: "dropped",
      notes: "de Beto",
    });
    expect(await db.select().from(libraryEntries)).toHaveLength(2);
  });

  it("caps the progress to the episodes of the title", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, series(7));
    await saveParts(db, media, [
      { kind: "season", number: 1, title: null, airDate: null },
      {
        kind: "episode",
        number: 1,
        title: null,
        airDate: null,
        seasonNumber: 1,
      },
      {
        kind: "episode",
        number: 2,
        title: null,
        airDate: null,
        seasonNumber: 1,
      },
    ]);

    await run(ana.id, [
      entry("tv/7", { status: "in_progress", progress: 999, finishedAt: null }),
    ]);

    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      status: "in_progress",
      progress: 2,
    });
  });

  it("never matches a title a person made for themselves", async () => {
    const ana = await newUser();
    await db.insert(mediaItems).values({ type: "custom", title: "Mine" });

    const result = await run(ana.id, [entry("movie/1")]);

    expect(taken(result).added).toBe(0);
  });
});

describe("importing titles we do not hold yet (SAG-241)", () => {
  it("does not ask the provider in the upload: the titles wait in a queue with the entry", async () => {
    const ana = await newUser();
    const tmdb = provider([movie(5, "Real title")]);

    const result = await run(
      ana.id,
      [entry("movie/5", { title: "Fake title" })],
      { providers: [tmdb] },
    );

    expect(result).toMatchObject({ added: 0, queued: 1, skipped: [] });
    expect(tmdb.getById).not.toHaveBeenCalled();
    expect(await db.select().from(mediaItems)).toHaveLength(0);
    const rows = (
      await db.execute(
        sql`SELECT title, state, attempts FROM import_rows ORDER BY position`,
      )
    ).rows;
    expect(rows).toEqual([
      { title: "Fake title", state: "pending", attempts: 0 },
    ]);
  });

  it("queues every title of a big file, with no cap, in one job", async () => {
    const ana = await newUser();
    const ids = Array.from({ length: 40 }, (_, i) => `movie/${i + 1}`);

    const result = await run(
      ana.id,
      ids.map((id) => entry(id)),
    );

    expect(taken(result).queued).toBe(40);
    const jobs = (
      await db.execute(
        sql`SELECT total, added, replaced, kept FROM import_jobs`,
      )
    ).rows;
    expect(jobs).toEqual([{ total: 40, added: 0, replaced: 0, kept: 0 }]);
  });

  it("skips a source that has no provider here, but still imports what it holds", async () => {
    const ana = await newUser();
    await saveMedia(db, movie(1));

    const result = await run(ana.id, [
      entry("movie/1"),
      { ...entry("x"), source: { provider: "mangadex", id: "abc" } },
    ]);

    expect(taken(result).added).toBe(1);
    expect(taken(result).skipped).toEqual([
      expect.objectContaining({ reason: "unsupported_provider" }),
    ]);
  });
});

describe("the preview", () => {
  it("counts what would happen and writes nothing", async () => {
    const ana = await newUser();
    const have = await saveMedia(db, movie(1));
    await saveMedia(db, movie(2));
    await addEntry(db, ana.id, have);

    const preview = await previewImport(
      { db, providers: [provider()] },
      ana.id,
      fileOf([entry("movie/1"), entry("movie/2"), entry("movie/3")]),
    );

    expect(preview).toMatchObject({
      add: 1,
      exists: 1,
      fetch: 1,
      shared: { public: 0, friends: 0 },
      skipped: [],
    });
    expect(await db.select().from(libraryEntries)).toHaveLength(1);
  });

  it("counts the new titles the file marks as public or for friends, not the ones already owned", async () => {
    const ana = await newUser();
    const have = await saveMedia(db, movie(1));
    await saveMedia(db, movie(2));
    await addEntry(db, ana.id, have);

    const preview = await previewImport(
      { db, providers: [provider()] },
      ana.id,
      fileOf([
        entry("movie/1", { visibility: "public" }),
        entry("movie/2", { visibility: "public" }),
        entry("movie/3", { visibility: "friends" }),
        entry("movie/4", { visibility: "private" }),
        entry("movie/5"),
      ]),
    );

    expect(preview.shared).toEqual({ public: 1, friends: 1 });
  });
});

describe("export, delete the account, create another, import", () => {
  it("brings the library back from the file", async () => {
    const ana = await newUser({ clerkId: "user_round_trip" });
    const first = await saveMedia(db, movie(1));
    const second = await saveMedia(db, series(2));
    for (const media of [first, second]) await addEntry(db, ana.id, media);
    await setEntry(db, ana.id, first, {
      status: "completed",
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      score: 10,
      startedAt: "2026-01-01",
      finishedAt: "2026-01-09",
      notes: "Una nota\ncon salto",
      visibility: "public",
    });
    await addViewing(db, ana.id, first, {
      startedOn: "2024-05-01",
      finishedOn: "2024-05-03",
      notes: "En el cine",
    });
    await setEntry(db, ana.id, second, {
      status: "paused",
      progress: 0,
      progressUnit: null,
      progressTotal: null,
      score: null,
      startedAt: "2026-02-01",
      finishedAt: null,
      notes: null,
      visibility: "private",
    });

    const exported = JSON.parse(
      JSON.stringify(await exportAccount(db, ana.id)),
    ) as { libraryEntries: unknown[] };
    await eraseAccount(db, "user_round_trip");
    expect(await db.select().from(libraryEntries)).toHaveLength(0);

    const again = await newUser();
    const result = await runImport(
      {
        db,
        providers: [provider()],
      },
      again.id,
      (() => {
        const parsed = parseImportFile(JSON.stringify(exported));
        if (!parsed.ok) throw new Error(parsed.error);
        return parsed.value;
      })(),
      { replace: false, keepVisibility: true, locale: "es" },
    );

    expect(result).toMatchObject({ added: 2, skipped: [] });
    expect(await getEntry(db, again.id, first, "es")).toMatchObject({
      status: "completed",
      score: 10,
      startedAt: "2026-01-01",
      finishedAt: "2026-01-09",
      notes: "Una nota\ncon salto",
      // The person kept the visibility of the file.
      visibility: "public",
    });
    expect(await getEntry(db, again.id, second, "es")).toMatchObject({
      status: "paused",
      startedAt: "2026-02-01",
      visibility: "private",
    });
    expect(await listViewings(db, again.id, first)).toEqual([
      expect.objectContaining({
        startedOn: "2024-05-01",
        finishedOn: "2024-05-03",
        notes: "En el cine",
      }),
    ]);
    expect(await db.select().from(libraryViewings)).toHaveLength(1);
  });
});

describe("the alerts switch of an entry in an import (SAG-101)", () => {
  const notifyOf = async (userId: string, mediaId: string) =>
    (await getEntry(db, userId, mediaId, "es"))?.notifyNewEpisodes;

  it("gives a new entry the switch of the file, and one with none is on", async () => {
    const ana = await newUser();
    const silenced = await saveMedia(db, series(1));
    const plain = await saveMedia(db, series(2));

    await run(ana.id, [
      entry("tv/1", { notifyNewEpisodes: false }),
      entry("tv/2"),
    ]);

    expect(await notifyOf(ana.id, silenced)).toBe(false);
    expect(await notifyOf(ana.id, plain)).toBe(true);
  });

  it("never changes the switch of an entry the person already has, even replacing it", async () => {
    const ana = await newUser();
    const on = await saveMedia(db, series(1));
    const off = await saveMedia(db, series(2));
    await addEntry(db, ana.id, on);
    await addEntry(db, ana.id, off);
    await setEntryNotifyNewEpisodes(db, ana.id, off, false);

    const result = await run(
      ana.id,
      [
        entry("tv/1", { notifyNewEpisodes: false }),
        entry("tv/2", { notifyNewEpisodes: true }),
      ],
      { replace: true },
    );

    expect(result).toMatchObject({ added: 0, replaced: 2 });
    expect(await notifyOf(ana.id, on)).toBe(true);
    expect(await notifyOf(ana.id, off)).toBe(false);
  });

  it("brings a title that was silenced back silenced, from an export, after the account was deleted", async () => {
    const ana = await newUser({ clerkId: "user_switch_round_trip" });
    const loud = await saveMedia(db, series(1));
    const quiet = await saveMedia(db, series(2));
    for (const media of [loud, quiet]) await addEntry(db, ana.id, media);
    await setEntryNotifyNewEpisodes(db, ana.id, quiet, false);

    const exported = JSON.parse(
      JSON.stringify(await exportAccount(db, ana.id)),
    ) as { libraryEntries: { notifyNewEpisodes?: boolean }[] };
    expect(
      exported.libraryEntries.map((e) => e.notifyNewEpisodes).sort(),
    ).toEqual([false, true]);
    await eraseAccount(db, "user_switch_round_trip");

    const again = await newUser();
    const parsed = parseImportFile(JSON.stringify(exported));
    if (!parsed.ok) throw new Error(parsed.error);
    await runImport(
      {
        db,
        providers: [provider()],
      },
      again.id,
      parsed.value,
      { replace: false, locale: "es" },
    );

    expect(await notifyOf(again.id, loud)).toBe(true);
    expect(await notifyOf(again.id, quiet)).toBe(false);
  });
});

describe("a file with characters Postgres refuses (SAG-191)", () => {
  // A null character and half of a surrogate pair, which only a file edited by hand can carry.
  const dirty = "a\u0000b\uD800c";

  it("writes the whole file, held titles and queued ones, without them", async () => {
    const ana = await newUser();
    const media = await saveMedia(db, movie(1));
    const queued = {
      ...entry("movie/2", { title: dirty, notes: dirty }),
      viewings: [{ startedOn: null, finishedOn: null, notes: dirty }],
    };
    const { source, ...named } = entry("movie/3", { title: dirty });
    void source;

    const result = await run(
      ana.id,
      [
        entry("movie/1", {
          title: dirty,
          notes: dirty,
          viewings: [{ startedOn: null, finishedOn: null, notes: dirty }],
        }),
        queued,
        { ...named, match: { kind: "tv", title: dirty, year: 2014 } },
        // Left out for having no source: its title is listed.
        { title: dirty },
      ],
      { providers: [provider([movie(2)])] },
    );

    expect(result).toMatchObject({
      added: 1,
      queued: 2,
      skipped: [{ title: "abc", reason: "no_source" }],
    });
    expect(await getEntry(db, ana.id, media, "es")).toMatchObject({
      notes: "abc",
    });
    expect(await listViewings(db, ana.id, media)).toEqual([
      expect.objectContaining({ notes: "abc" }),
    ]);
    const { rows } = await db.execute(sql`
      SELECT title, entry->>'notes' AS notes, entry->'match'->>'title' AS name
      FROM import_rows ORDER BY position`);
    expect(rows).toEqual([
      { title: "abc", notes: "abc", name: null },
      { title: "abc", notes: "Muy buena", name: "abc" },
      { title: "abc", notes: null, name: null },
    ]);
  });
});
