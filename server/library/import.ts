import type { SqlExecutor } from "../db/clerk-sync";
import {
  lookupTitles,
  matchTitlesByName,
  writeEntries,
  type EntryToWrite,
  type KnownTitle,
} from "../db/import";
import type { ProfileDb } from "../db/profile";
import { hasPinnedFavorites } from "../db/favorite-places";
import {
  cancelImport,
  enqueueImport,
  hasRoomInQueue,
  startImport,
} from "../db/import-queue";
import { titleFetchesPerDay } from "../db/title-budget";
import type { MediaProvider } from "../providers/types";
import {
  keyOf,
  normalizeImported,
  type ImportEntry,
  type ParsedImport,
  type Skipped,
} from "./import-file";

/** The database of the Worker is both: plain queries for the writes and `execute` for the provider. */
type Db = ProfileDb & SqlExecutor;

type Classified = {
  /** In the database already, with or without an entry of this person. */
  known: { key: string; entry: ImportEntry; title: KnownTitle }[];
  /** Not in the database: they wait in the queue until the provider is asked for them. */
  toFetch: { key: string; entry: ImportEntry }[];
  skipped: Skipped[];
};

/** The file without the places of its pinned favorites: they stay favorites, not pinned. */
const withoutPlaces = (parsed: ParsedImport): ParsedImport => ({
  ...parsed,
  entries: parsed.entries.map((item) => ({
    ...item,
    entry: { ...item.entry, favoriteRank: null },
  })),
  toMatch: parsed.toMatch.map((item) => ({
    ...item,
    entry: { ...item.entry, favoriteRank: null },
  })),
});

/**
 * The titles of the file with no id of ours that we hold under that very name, year and kind get
 * the id of that title (ADR-072), so they are written at once instead of waiting in the queue for
 * TMDB. One query. A title the file already names by its id makes the second one a duplicate.
 */
async function matchByName(
  db: Db,
  parsed: ParsedImport,
): Promise<ParsedImport> {
  const found = await matchTitlesByName(
    db,
    parsed.toMatch.map(({ key, entry }) => ({ key, ...entry.match })),
  );
  if (found.size === 0) return parsed;
  const named = new Set(parsed.entries.map(({ key }) => key));
  const entries = [...parsed.entries];
  const toMatch: ParsedImport["toMatch"] = [];
  const skipped = [...parsed.skipped];
  for (const item of parsed.toMatch) {
    const source = found.get(item.key);
    if (!source) {
      toMatch.push(item);
      continue;
    }
    const key = keyOf(source);
    if (named.has(key)) {
      skipped.push({ title: item.entry.title, reason: "duplicate" });
      continue;
    }
    named.add(key);
    entries.push({ key, entry: { ...item.entry, source } });
  }
  return { entries, toMatch, skipped };
}

/** Sorts the entries of a file by what an import would do with each. One query. */
async function classify(
  db: Db,
  userId: string,
  parsed: ParsedImport,
  providers: readonly MediaProvider[],
): Promise<Classified> {
  const titles = await lookupTitles(
    db,
    userId,
    parsed.entries.map(({ entry }) => entry.source),
  );
  const asked = new Set(providers.map((provider) => provider.id as string));
  const result: Classified = {
    known: [],
    toFetch: [],
    skipped: [...parsed.skipped],
  };
  for (const { key, entry } of parsed.entries) {
    const title = titles.get(key);
    if (title) {
      result.known.push({ key, entry, title });
    } else if (!asked.has(entry.source.provider)) {
      result.skipped.push({
        title: entry.title,
        reason: "unsupported_provider",
      });
    } else {
      result.toFetch.push({ key, entry });
    }
  }
  return result;
}

type ImportPreview = {
  /** Titles from a provider that one person may bring in a day: the pace of the queue. */
  perDay: number;
  /** Titles we hold that the person does not have yet: they will be added. */
  add: number;
  /** Titles the person already has: they stay as they are, unless they choose to replace. */
  exists: number;
  /** Titles we do not hold yet: they are asked of the provider in the background, within the daily budget. */
  fetch: number;
  /** Titles with no id of ours that the queue looks for by name and year (SAG-243). */
  match: number;
  /**
   * Of the titles that would be added (those we hold and those asked of the provider), how many
   * the file marks as public or for friends. They become private unless the person keeps the
   * visibility of the file.
   */
  shared: { public: number; friends: number };
  skipped: Skipped[];
};

/** What an import of this file would do, without writing anything. */
export async function previewImport(
  deps: { db: Db; providers: readonly MediaProvider[] },
  userId: string,
  parsed: ParsedImport,
): Promise<ImportPreview> {
  const file = await matchByName(deps.db, parsed);
  const sorted = await classify(deps.db, userId, file, deps.providers);
  const added = [
    ...sorted.known.filter(({ title }) => !title.hasEntry),
    ...sorted.toFetch,
    ...file.toMatch,
  ];
  const countOf = (visibility: ImportEntry["visibility"]) =>
    added.filter(({ entry }) => entry.visibility === visibility).length;
  return {
    perDay: titleFetchesPerDay,
    add: sorted.known.filter(({ title }) => !title.hasEntry).length,
    exists: sorted.known.filter(({ title }) => title.hasEntry).length,
    fetch: sorted.toFetch.length,
    match: file.toMatch.length,
    shared: { public: countOf("public"), friends: countOf("friends") },
    skipped: sorted.skipped,
  };
}

/**
 * The rows to write for the entries whose title we now hold. Two ids of one title would write the
 * same entry twice: the first one wins and the other is listed as a duplicate. Written once for the
 * upload and for the queue (ADR-033).
 */
export function entriesToWrite(
  ready: readonly { entry: ImportEntry; title: KnownTitle }[],
  keepVisibility: boolean,
): { rows: EntryToWrite[]; duplicates: ImportEntry[] } {
  const seen = new Set<string>();
  const rows: EntryToWrite[] = [];
  const duplicates: ImportEntry[] = [];
  for (const { entry, title } of ready) {
    if (seen.has(title.mediaId)) {
      duplicates.push(entry);
      continue;
    }
    seen.add(title.mediaId);
    rows.push({
      mediaId: title.mediaId,
      ...normalizeImported(entry, title, keepVisibility),
      viewings: entry.viewings,
    });
  }
  return { rows, duplicates };
}

type ImportResult = {
  added: number;
  replaced: number;
  /** Entries the person already had that were left as they were. */
  kept: number;
  /** Titles that wait in the queue for the provider. */
  queued: number;
  skipped: Skipped[];
};

type ImportRefusal = "queue_full" | "day_limit" | "busy";

/**
 * Imports the entries of a file for `userId`, who comes from the session. The titles we already
 * hold are written now, in one statement. The ones only a provider knows are not asked for here
 * (a request has 50 subrequests, a title costs up to 6): they are stored with the choices of the
 * person as a job of the queue, and the scheduled job saves them within the daily budget
 * (`processImportBatch`, ADR-047). Nothing in the file chooses the person or an id of ours, and the
 * visibility of the file counts only with `keepVisibility`, only for new entries.
 *
 * A file whose new titles do not fit in what the person may have waiting (SAG-368) is refused
 * whole, before anything is written. So is a file past the imports of the day (`day_limit`) and one
 * sent while another import of the person is being written (`busy`): an import holds its person
 * from its first statement to the one that queues, so two never count what waits at once. One that
 * ended with nothing of the file written (it did not fit, or it failed before the write) gives its
 * import of the day back; once the write was asked for, the import counts, whatever came after.
 */
export async function runImport(
  deps: { db: Db; providers: readonly MediaProvider[] },
  userId: string,
  parsed: ParsedImport,
  options: { replace: boolean; keepVisibility?: boolean; locale: "es" | "en" },
): Promise<ImportResult | ImportRefusal> {
  const { db } = deps;
  const start = await startImport(db, userId);
  if (start === "limit") return "day_limit";
  if (start === "busy") return "busy";
  // The account was erased after the session was read: nothing is held and nothing is written.
  if (start === "gone") throw new Error("The account of the import is gone");
  const { hold } = start;
  // Whether nothing of the file was written, so its import of the day can be given back.
  let unwritten = true;
  /** Lets the person go. If it fails, the hold runs out by itself and the import stays counted. */
  const letGo = async () => {
    try {
      await cancelImport(db, userId, hold, unwritten);
    } catch {
      // What the import itself did is the thing to answer.
    }
  };
  let result: ImportResult | "queue_full";
  try {
    result = await writeImport(deps, userId, parsed, options, hold, () => {
      unwritten = false;
    });
  } catch (error) {
    await letGo();
    throw error;
  }
  if (result === "queue_full") await letGo();
  return result;
}

/**
 * The writes of an import that has started (`runImport`). `onWrite` is called right before the
 * first write is asked for: a failure after it may have written.
 */
async function writeImport(
  deps: { db: Db; providers: readonly MediaProvider[] },
  userId: string,
  parsed: ParsedImport,
  options: { replace: boolean; keepVisibility?: boolean; locale: "es" | "en" },
  hold: string,
  onWrite: () => void,
): Promise<ImportResult | "queue_full"> {
  const { db, providers } = deps;
  // The places of pinned favorites in the file count only for a person who has pinned none when the
  // file is sent, such as a backup restored into a new account (SAG-275, ADR-069). Decided once
  // here, because the titles of the queue are written later, in several statements.
  const file = await matchByName(
    db,
    (await hasPinnedFavorites(db, userId)) ? withoutPlaces(parsed) : parsed,
  );
  const sorted = await classify(db, userId, file, providers);
  const keepVisibility = options.keepVisibility ?? false;
  const skipped = [...sorted.skipped];
  const waiting = sorted.toFetch.length + file.toMatch.length;
  if (!(await hasRoomInQueue(db, userId, waiting))) return "queue_full";

  const { rows, duplicates } = entriesToWrite(sorted.known, keepVisibility);
  for (const entry of duplicates) {
    skipped.push({ title: entry.title, reason: "duplicate" });
  }
  onWrite();
  const written = await writeEntries(db, userId, rows, options.replace);
  const kept = rows.length - written.added - written.replaced;

  // Every entry that is not in the library has a place, so the list keeps a stable order.
  let next = 0;
  const position = () => next++;
  const pending = [...sorted.toFetch, ...file.toMatch].map(({ entry }) => ({
    position: position(),
    title: entry.title,
    entry,
  }));
  const left = skipped.map((item) => ({
    position: position(),
    title: item.title,
    reason: item.reason,
  }));
  const queued = await enqueueImport(
    db,
    userId,
    {
      replace: options.replace,
      keepVisibility,
      locale: options.locale,
      total: file.entries.length + file.toMatch.length + file.skipped.length,
      written: { added: written.added, replaced: written.replaced, kept },
      pending,
      skipped: left,
    },
    hold,
  );
  // Only for an import that outlived its hold (`startImport`), so another one of the person took
  // the room meanwhile: the titles we hold are written, and nothing of this file waits.
  if (queued === null) return "queue_full";
  return {
    added: written.added,
    replaced: written.replaced,
    kept,
    queued: pending.length,
    skipped,
  };
}
