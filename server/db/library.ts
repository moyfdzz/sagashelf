import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { activityCtes } from "./activity";
import { sectionOrderSql, sectionsOfEntrySql } from "./favorites";
import { activityOf, rewatchActivity } from "../library/activity";
import type { ProfileDb } from "./profile";
import { libraryEntries, mediaItems } from "./schema";
import {
  adultShownSql,
  isCustomSql,
  kindSql,
  localizedTitleSql,
  sharedTitleSql,
} from "./titles";
import type { Locale } from "../providers/types";
import type { EntryState, SeasonCount } from "../library/rules";
import { type LibraryQuery } from "../library/schema";
import {
  librarySections,
  pageSize,
  type LibrarySectionKey,
  type LibraryStatus,
  type LibraryType,
  type Visibility,
} from "../library/values";
import { maxViewings } from "./viewings";

// Neon (HTTP) and `pg` both answer a raw statement with `{ rows }`; the type of the shared
// database does not say so.
type RawRows = { rows: Record<string, unknown>[] };

// Every query here has the id of the person in its WHERE, taken from the verified session by the
// caller. A title id from the address or from the form is never enough to read or change an entry.

/** Episodes of one title, season by season. Specials (season 0) are not counted. */
export async function getSeasonCounts(
  db: ProfileDb,
  mediaId: string,
): Promise<SeasonCount[]> {
  const { rows } = (await db.execute(sql`
    SELECT s.number AS season, count(e.id)::int AS episodes
    FROM media_parts s
    LEFT JOIN media_parts e ON e.parent_id = s.id AND e.kind = 'episode'
    WHERE s.media_id = ${mediaId}::uuid AND s.kind = 'season' AND s.number > 0
    GROUP BY s.number
    ORDER BY s.number
  `)) as RawRows;
  return rows.map((row) => ({
    number: Number(row.season),
    episodes: Number(row.episodes),
  }));
}

export const totalEpisodes = (seasons: readonly SeasonCount[]) =>
  seasons.reduce((sum, season) => sum + season.episodes, 0);

export type StoredEntry = EntryState & {
  mediaId: string;
  title: string;
  /** The kind of story: the type, or the kind the owner chose for a custom title (`kindSql`). */
  type: string;
  /** A title the person made for themselves (SAG-19): it has no page and cannot be reviewed. */
  custom: boolean;
  year: number | null;
  imageUrl: string | null;
  /** Whether the person is told about the new episodes of this title (SAG-101). */
  notifyNewEpisodes: boolean;
  /** Whether the person marked this title as a favorite (SAG-112). */
  favorite: boolean;
  /** Whether the person pinned this favorite to their profile (SAG-275). */
  pinned: boolean;
  updatedAt: Date;
  /**
   * `updated_at` with its microseconds, as text. A JavaScript date keeps milliseconds only, so a
   * row written by the database itself would never match a date read back. `saveEntry` compares it.
   */
  version: string;
};

// The same expression is read (`version`) and compared (`saveEntry`), so both stay in step.
const versionSql = sql<string>`(${libraryEntries.updatedAt} AT TIME ZONE 'UTC')::text`;

const entryColumns = (locale: Locale) => ({
  mediaId: libraryEntries.mediaId,
  status: libraryEntries.status,
  progress: libraryEntries.progress,
  progressUnit: libraryEntries.progressUnit,
  progressTotal: libraryEntries.progressTotal,
  score: libraryEntries.score,
  startedAt: libraryEntries.startedAt,
  finishedAt: libraryEntries.finishedAt,
  notes: libraryEntries.notes,
  visibility: libraryEntries.visibility,
  notifyNewEpisodes: libraryEntries.notifyNewEpisodes,
  favorite: sql<boolean>`(${libraryEntries.favoritedAt} IS NOT NULL)`,
  pinned: sql<boolean>`(${libraryEntries.favoriteRank} IS NOT NULL)`,
  updatedAt: libraryEntries.updatedAt,
  version: versionSql,
  title: localizedTitleSql("media_items", locale),
  type: kindSql("media_items"),
  custom: isCustomSql("media_items"),
  year: mediaItems.year,
  imageUrl: mediaItems.imageUrl,
});

/** The entry of this person for this title, or null when they have none. */
export async function getEntry(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  locale: Locale,
): Promise<StoredEntry | null> {
  const [row] = await db
    .select(entryColumns(locale))
    .from(libraryEntries)
    .innerJoin(mediaItems, eq(libraryEntries.mediaId, mediaItems.id))
    .where(
      and(
        eq(libraryEntries.userId, userId),
        eq(libraryEntries.mediaId, mediaId),
        // An adult title is hidden, not deleted, while the person has it off (SAG-70).
        adultShownSql("media_items", userId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The status this person gave to each of these titles, for the ones they hold. A title they do
 * not hold is not in the answer. The id of the person comes from the session, and the ids are the
 * ones of the results of a search.
 */
export async function getEntryStatuses(
  db: ProfileDb,
  userId: string,
  mediaIds: readonly string[],
): Promise<Map<string, LibraryStatus>> {
  if (mediaIds.length === 0) return new Map();
  const rows = await db
    .select({ mediaId: libraryEntries.mediaId, status: libraryEntries.status })
    .from(libraryEntries)
    .where(
      and(
        eq(libraryEntries.userId, userId),
        inArray(libraryEntries.mediaId, [...mediaIds]),
      ),
    );
  return new Map(rows.map((row) => [row.mediaId, row.status]));
}

/**
 * Adds a title to the library as "planned". A title that is already there stays as it is. A
 * title that does not exist, or that a person made for themselves (`custom`), is not added here.
 * Returns whether the title can be added: false means there is no such title.
 */
export async function addEntry(
  db: ProfileDb,
  userId: string,
  mediaId: string,
): Promise<boolean> {
  const { rows } = (await db.execute(sql`
    WITH target AS (
      SELECT id FROM media_items
      WHERE id = ${mediaId}::uuid AND ${sharedTitleSql("media_items")}
        AND ${adultShownSql("media_items", userId)}
    ),
    added AS (
      INSERT INTO library_entries (user_id, media_id)
      SELECT ${userId}::uuid, id FROM target
      ON CONFLICT ON CONSTRAINT library_entries_user_media_unique DO NOTHING
    )
    SELECT count(*)::int AS found FROM target
  `)) as RawRows;
  return Number(rows[0]?.found) > 0;
}

/**
 * `saved`: the entry was written. `missing`: this person has no such entry. `conflict`: the entry
 * changed after it was read, so nothing was written and the caller must read it again.
 */
export type SaveResult = "saved" | "missing" | "conflict";

/** `rewatchEntry` adds `refused`: the entry is not completed, or its history is full. */
export type RewatchResult = SaveResult | "refused";

/** The entry of this person for this title. */
const ownedBy = (userId: string, mediaId: string) =>
  and(eq(libraryEntries.userId, userId), eq(libraryEntries.mediaId, mediaId));

/**
 * The entry as the caller read it: its state and its `version`. A write takes the whole of it, not
 * only the version, because the activity of the change (SAG-44) is worked out from what it was.
 */
export type ReadEntry = EntryState & { version: string };

/**
 * Writes the entry of this person for this title, only if it still has the `version` it had when
 * it was read, in the same statement: a "+1" that read a public entry cannot bring it back after
 * the person made it private, and two "+1" never both write the same number. The version is not
 * optional on purpose: a caller that forgets it must not get an unconditional overwrite. The same
 * statement writes the activity of the change (`activityOf`, ADR-054), so there is an event if and
 * only if the entry was written.
 */
export async function saveEntry(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  next: EntryState,
  read: ReadEntry,
): Promise<SaveResult> {
  const { rows } = (await db.execute(sql`
    WITH written AS (
      UPDATE library_entries
      SET status = ${next.status}::library_status, progress = ${next.progress}::int,
          progress_unit = ${next.progressUnit}::text, progress_total = ${next.progressTotal}::int,
          score = ${next.score}::smallint, started_at = ${next.startedAt}::date,
          finished_at = ${next.finishedAt}::date, notes = ${next.notes}::text,
          visibility = ${next.visibility}::privacy_level,
          -- The clock of the database, to the microsecond, and never the same twice in a row: a
          -- JavaScript date has milliseconds only, so two writes in one could carry the same version.
          updated_at = clock_timestamp()
      WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
        AND ${versionSql} = ${read.version}
      RETURNING id, user_id, visibility
    )${activityCtes(userId, mediaId, activityOf(read, next))}
    SELECT count(*)::int AS written FROM written
  `)) as RawRows;
  if (Number(rows[0]?.written) > 0) return "saved";
  // Nothing matched: either the entry is gone or it changed. Only the answer depends on this
  // second read, never the write.
  const [still] = await db
    .select({ id: libraryEntries.id })
    .from(libraryEntries)
    .where(ownedBy(userId, mediaId))
    .limit(1);
  return still ? "conflict" : "missing";
}

/**
 * Turns the alerts of new episodes of one title on or off for this person (SAG-101, ADR-030). It does
 * not change `updated_at`, so silencing a title does not move it up the list of what was changed
 * lately: the column is set to itself, because Drizzle would otherwise stamp it (`$onUpdate`). The
 * id of the person is the one of the session. False when they have no such entry.
 */
export async function setEntryNotifyNewEpisodes(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  notify: boolean,
): Promise<boolean> {
  const updated = await db
    .update(libraryEntries)
    .set({
      notifyNewEpisodes: notify,
      updatedAt: sql`${libraryEntries.updatedAt}`,
    })
    .where(
      and(
        eq(libraryEntries.userId, userId),
        eq(libraryEntries.mediaId, mediaId),
      ),
    )
    .returning({ id: libraryEntries.id });
  return updated.length > 0;
}

/**
 * Starts a completed title again: saves the run that ends in the history of viewings, with its
 * dates, and writes the entry as the rules decided. One statement, so the run is saved if and only
 * if the entry restarts, and only if the entry still has the `version` it had when it was read
 * (`conflict` otherwise, nothing written). `missing`: the person has no entry for the title.
 * `refused`: the entry is not completed, or it already holds the most viewings it can. The same
 * statement writes the `started` event of the rewatch (ADR-054).
 */
export async function rewatchEntry(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  next: EntryState,
  read: ReadEntry,
): Promise<RewatchResult> {
  const { version } = read;
  const { rows } = (await db.execute(sql`
    WITH archived AS (
      INSERT INTO library_viewings (entry_id, started_on, finished_on)
      SELECT id, started_at, finished_at FROM library_entries
      WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid AND status = 'completed'
        AND ${versionSql} = ${version}
        AND (SELECT count(*) FROM library_viewings WHERE entry_id = library_entries.id) < ${maxViewings}
      RETURNING entry_id
    ),
    written AS (
      UPDATE library_entries
      SET status = ${next.status}::library_status, progress = ${next.progress},
          started_at = ${next.startedAt}::date, finished_at = ${next.finishedAt}::date,
          updated_at = clock_timestamp()
      WHERE id IN (SELECT entry_id FROM archived)
      RETURNING id, user_id, visibility
    )${activityCtes(userId, mediaId, [rewatchActivity])}
    SELECT id FROM written
  `)) as RawRows;
  if (rows.length > 0) return "saved";
  // Nothing restarted: the entry changed since it was read, or the rules refuse it. Only the
  // answer depends on this second read, never the write.
  // The entry is looked up by person and title only, so one that was deleted is `missing` and
  // not a conflict that no retry could ever solve.
  const [now] = await db
    .select({ version: versionSql })
    .from(libraryEntries)
    .where(ownedBy(userId, mediaId))
    .limit(1);
  if (!now) return "missing";
  return now.version === version ? "refused" : "conflict";
}

/**
 * Removes the entry of this person for this title, and in the same statement their activity of the
 * title (SAG-44) and their review of it with its likes (ADR-053): the page warns that removing it
 * deletes them, so they are deleted, not only hidden. False when they had none.
 */
export async function removeEntry(
  db: ProfileDb,
  userId: string,
  mediaId: string,
): Promise<boolean> {
  const { rows } = (await db.execute(sql`
    WITH removed AS (
      DELETE FROM library_entries
      WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
      RETURNING id
    ),
    events AS (
      DELETE FROM activity WHERE actor_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
    ),
    review AS (
      DELETE FROM reviews WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
    )
    SELECT count(*)::int AS removed FROM removed
  `)) as RawRows;
  return Number(rows[0]?.removed) > 0;
}

export type LibraryRow = {
  mediaId: string;
  title: string;
  type: string;
  year: number | null;
  imageUrl: string | null;
  status: EntryState["status"];
  progress: number;
  totalEpisodes: number;
  progressUnit: EntryState["progressUnit"];
  progressTotal: number | null;
  score: number | null;
  visibility: Visibility;
  /** The private notes of the person, up to the limit of the editor. */
  notes: string | null;
  /** The earlier viewings, and the current run if it is completed. */
  timesWatched: number;
};

// "Recent", the sort a library opens with, is the order of the profile (SAG-275): the pinned
// favorites first, then by when they were marked; a status by when the entry last changed. The
// other sorts order every section, the favorites too, by what they name.
const orderBy = (locale: Locale): Record<LibraryQuery["sort"], SQL[]> => ({
  recent: sectionOrderSql("library_entries"),
  title: [asc(sql`lower(${localizedTitleSql("media_items", locale)})`)],
  score: [
    sql`${libraryEntries.score} DESC NULLS LAST`,
    desc(libraryEntries.updatedAt),
  ],
  year: [
    sql`${mediaItems.year} DESC NULLS LAST`,
    desc(libraryEntries.updatedAt),
  ],
});

/**
 * A title matches the search when it contains the text, ignoring case and accents, in its name,
 * its original title or the name it has in any language we hold. Both sides are folded first and
 * compared with `strpos`, not `LIKE`: folding turns some signs into `%`, `_` and `\` ("％" into
 * "%"), which a pattern would take for wildcards (SAG-289). A text that folds into nothing (a
 * lone accent) matches nothing, where `strpos` would find it in every title.
 */
function matchesSearch(text: string): SQL {
  const needle = sql`immutable_unaccent(lower(${text}::text))`;
  const contains = (value: SQL) =>
    sql`strpos(immutable_unaccent(lower(${value})), ${needle}) > 0`;
  return sql`(${needle} <> '' AND (
    ${contains(sql`${mediaItems.title}`)}
    OR ${contains(sql`coalesce(${mediaItems.originalTitle}, '')`)}
    OR EXISTS (
      SELECT 1 FROM jsonb_each_text(${mediaItems.titles}) AS other_title
      WHERE ${contains(sql`other_title.value`)}
    )
  ))`;
}

function filtersOf(
  userId: string,
  query: LibraryQuery,
  withType: boolean,
): SQL {
  const parts: SQL[] = [
    eq(libraryEntries.userId, userId),
    // An adult title is hidden, not deleted, while the person has it off (SAG-70).
    adultShownSql("media_items", userId),
  ];
  // A custom title is filed under the kind its owner chose (SAG-19).
  if (withType && query.type) {
    parts.push(sql`${kindSql("media_items")} = ${query.type}`);
  }
  if (query.year) parts.push(eq(mediaItems.year, query.year));
  // "Score" filters by a minimum: 8 shows everything rated 8 or higher. "none" is the opposite end:
  // what was never rated, which no minimum can show.
  if (query.score === "none") parts.push(sql`${libraryEntries.score} IS NULL`);
  else if (query.score) {
    parts.push(sql`${libraryEntries.score} >= ${query.score}`);
  }
  if (query.rated) parts.push(eq(libraryEntries.score, query.rated));
  // The genres are a list of keys: the title holds the one that was asked for (SAG-86).
  if (query.genre) {
    parts.push(
      sql`${mediaItems.genres} @> ${JSON.stringify([query.genre])}::jsonb`,
    );
  }
  if (query.visibility) {
    parts.push(eq(libraryEntries.visibility, query.visibility));
  }
  if (query.q) parts.push(matchesSearch(query.q));
  return and(...parts) ?? sql`true`;
}

export type LibrarySection = {
  /** The status of the section, or `favorites` (SAG-112). */
  status: LibrarySectionKey;
  /** Every entry of the section that matches, not only the ones of this page. */
  total: number;
  page: number;
  pages: number;
  rows: LibraryRow[];
};

export type Library = {
  /** Entries that match the search and the filters, by tab: all of them, and each type. */
  counts: Record<"all" | LibraryType, number>;
  /** The favorites and the five statuses of the tab, in the order they are shown, empty ones included. */
  sections: LibrarySection[];
};

// Each entry is in the section of its status, and a favorite also in `favorites` (SAG-112).
const sectionsOfEntry = sectionsOfEntrySql("library_entries");

/**
 * The library of this person for one tab: how many entries each tab has, and a page of every
 * section. Two queries however many sections there are: one counts by type and status
 * (which gives the totals and clamps each page to the last one that exists), and one takes the
 * page of every section with a window function. The search and the filters apply to both, the
 * type only to the second.
 */
export async function listLibrary(
  db: ProfileDb,
  userId: string,
  query: LibraryQuery,
  locale: Locale,
): Promise<Library> {
  const { rows: counted } = (await db.execute(sql`
    SELECT ${kindSql("media_items")} AS type, s.section, count(*)::int AS total
    FROM ${libraryEntries}
    JOIN ${mediaItems} ON ${libraryEntries.mediaId} = ${mediaItems.id}
    ${sectionsOfEntry}
    WHERE ${filtersOf(userId, query, false)} AND s.section IS NOT NULL
    GROUP BY 1, 2
  `)) as RawRows;

  const counts: Library["counts"] = {
    all: 0,
    anime: 0,
    movie: 0,
    series: 0,
    book: 0,
    manga: 0,
  };
  const totals: Record<string, number> = {};
  for (const row of counted) {
    const total = Number(row.total);
    const type = String(row.type);
    const section = String(row.section);
    // A favorite is counted once, in its status.
    if (section !== "favorites") {
      counts.all += total;
      if (type in counts) counts[type as LibraryType] += total;
    }
    if (!query.type || query.type === type) {
      totals[section] = (totals[section] ?? 0) + total;
    }
  }

  // A page past the last one (a link that went stale) shows the last one.
  const pageCount = (section: LibrarySectionKey) =>
    Math.max(1, Math.ceil((totals[section] ?? 0) / pageSize));
  const pages = Object.fromEntries(
    librarySections.map((section) => [
      section,
      Math.min(query.pages[section], pageCount(section)),
    ]),
  ) as Record<LibrarySectionKey, number>;

  const bySection = new Map<string, LibraryRow[]>();
  if (Object.keys(totals).length > 0) {
    const pagesJson = JSON.stringify(pages);
    const { rows } = (await db.execute(sql`
      SELECT * FROM (
        SELECT ${libraryEntries.mediaId} AS media_id,
               ${localizedTitleSql("media_items", locale)} AS title,
               ${kindSql("media_items")} AS type, ${mediaItems.year} AS year,
               ${mediaItems.imageUrl} AS image_url, ${libraryEntries.status}::text AS status,
               s.section,
               ${libraryEntries.progress} AS progress, ${libraryEntries.score} AS score,
               ${libraryEntries.progressUnit} AS progress_unit,
               ${libraryEntries.progressTotal} AS progress_total,
               ${libraryEntries.visibility}::text AS visibility,
               ${libraryEntries.notes} AS notes,
               (
                 SELECT count(*)::int FROM library_viewings v WHERE v.entry_id = ${libraryEntries.id}
               ) + (CASE WHEN ${libraryEntries.status} = 'completed' THEN 1 ELSE 0 END)
                 AS times_watched,
               (
                 SELECT count(*)::int FROM media_parts e
                 JOIN media_parts s ON s.id = e.parent_id
                 WHERE e.media_id = ${mediaItems.id} AND e.kind = 'episode' AND s.number > 0
               ) AS total_episodes,
               row_number() OVER (
                 PARTITION BY s.section
                 ORDER BY ${sql.join(orderBy(locale)[query.sort], sql`, `)}, ${libraryEntries.id}
               ) AS rn
        FROM ${libraryEntries}
        JOIN ${mediaItems} ON ${libraryEntries.mediaId} = ${mediaItems.id}
        ${sectionsOfEntry}
        WHERE ${filtersOf(userId, query, true)} AND s.section IS NOT NULL
      ) ranked
      WHERE ranked.rn > ((${pagesJson}::jsonb ->> ranked.section)::int - 1) * ${pageSize}::int
        AND ranked.rn <= (${pagesJson}::jsonb ->> ranked.section)::int * ${pageSize}::int
      ORDER BY ranked.rn
    `)) as RawRows;
    for (const row of rows) {
      const status = String(row.status);
      const section = String(row.section);
      const list = bySection.get(section) ?? [];
      list.push({
        mediaId: String(row.media_id),
        title: String(row.title),
        type: String(row.type),
        year: row.year === null ? null : Number(row.year),
        imageUrl: row.image_url === null ? null : String(row.image_url),
        status: status as LibraryStatus,
        progress: Number(row.progress),
        score: row.score === null ? null : Number(row.score),
        visibility: String(row.visibility) as Visibility,
        notes: row.notes === null ? null : String(row.notes),
        timesWatched: Number(row.times_watched),
        totalEpisodes: Number(row.total_episodes),
        progressUnit:
          row.progress_unit === null
            ? null
            : (String(row.progress_unit) as LibraryRow["progressUnit"]),
        progressTotal:
          row.progress_total === null ? null : Number(row.progress_total),
      });
      bySection.set(section, list);
    }
  }

  return {
    counts,
    sections: librarySections.map((section) => ({
      status: section,
      total: totals[section] ?? 0,
      page: pages[section],
      pages: pageCount(section),
      rows: bySection.get(section) ?? [],
    })),
  };
}
