import { sql, type SQL } from "drizzle-orm";

import { surnameOf } from "../providers/match-name";
import { matchProviderOf } from "../providers/types";
import type { ProfileDb } from "./profile";
import { adultShownSql, sharedTitleSql } from "./titles";

// Neon (HTTP) and `pg` both answer a raw statement with `{ rows }`; the type of the shared
// database does not say so.
type RawRows = { rows: Record<string, unknown>[] };

/** A title we already hold, found by its id in its source. */
export type KnownTitle = {
  mediaId: string;
  /** Whether this person already has it in their library. */
  hasEntry: boolean;
  /** Episodes of the title, specials not counted. 0 for a movie. */
  episodes: number;
  /** The kind of title, which decides the units its progress can count. */
  type: string;
};

/**
 * Finds, in one query, the titles of the file that we already hold, by the id of their source
 * (the key is `provider:id`). A title a person made for themselves (`custom`) is never found.
 * `hasEntry` looks only at the entries of `userId`, who comes from the session.
 */
export async function lookupTitles(
  db: ProfileDb,
  userId: string,
  sources: readonly { provider: string; id: string }[],
): Promise<Map<string, KnownTitle>> {
  if (sources.length === 0) return new Map();
  const { rows } = (await db.execute(sql`
    SELECT e.provider::text AS provider, e.external_id, m.id AS media_id, m.type::text AS type,
           EXISTS (
             SELECT 1 FROM library_entries l
             WHERE l.user_id = ${userId}::uuid AND l.media_id = m.id
           ) AS has_entry,
           (
             SELECT count(*)::int FROM media_parts p
             JOIN media_parts s ON s.id = p.parent_id
             WHERE p.media_id = m.id AND p.kind = 'episode' AND s.number > 0
           ) AS episodes
    FROM jsonb_to_recordset(${JSON.stringify(sources)}::jsonb) AS x(provider text, id text)
    JOIN media_external_ids e ON e.provider::text = x.provider AND e.external_id = x.id
    JOIN media_items m ON m.id = e.media_id AND ${sharedTitleSql("m")}
  `)) as RawRows;
  return new Map(
    rows.map((row) => [
      `${String(row.provider)}:${String(row.external_id)}`,
      {
        mediaId: String(row.media_id),
        hasEntry: row.has_entry === true,
        episodes: Number(row.episodes),
        type: String(row.type),
      },
    ]),
  );
}

/**
 * A title of a file with no id of ours, to look for by name among the titles we hold (SAG-52,
 * SAG-297): a movie or a series by its year, a book by its author or its year, a manga by its year.
 */
export type TitleByName = { key: string; title: string } & (
  | { kind: "movie" | "tv"; year: number; anime: boolean }
  | { kind: "book"; year: number | null; author: string | null }
  | { kind: "manga"; year: number }
);

type Found = {
  provider: (typeof matchProviderOf)[TitleByName["kind"]];
  id: string;
};

/**
 * Finds, in one query, the titles of a file we already hold whose name is the one given and that
 * fit the rest of the row (ADR-072): the name equals the title, the original title or the Spanish
 * or English name, accents and capitals aside. A movie or a series has the year saved and the TMDB
 * kind of its id (and is an anime when an anime is asked for); a manga has the year saved; a book
 * has an author whose last word is the one written, or the year saved when no author is given
 * (SAG-297). The author is compared here, with `surnameOf`, so the rule is the one `pickBook` uses
 * on Open Library, the year breaking a tie as it does there. Only a name that fits exactly one
 * title is answered, with its id in the catalog of its kind; none, or two, leave it to the queue,
 * which asks that catalog. A title a person made for themselves is never found, nor an adult one:
 * the lookups of the queue leave them out too.
 */
export async function matchTitlesByName(
  db: ProfileDb,
  wanted: readonly TitleByName[],
): Promise<Map<string, Found>> {
  const asked = wanted.flatMap((item) => {
    const surname =
      item.kind === "book" && item.author !== null
        ? surnameOf(item.author)
        : null;
    // An author with no word in it is no author: the queue refuses it too (`pickBook`).
    if (item.kind === "book" && item.author !== null && surname === null) {
      return [];
    }
    return [{ item, surname }];
  });
  if (asked.length === 0) return new Map();
  const rows = asked.map(({ item, surname }) => ({
    key: item.key,
    title: item.title,
    kind: item.kind,
    year: item.year,
    anime: item.kind === "movie" || item.kind === "tv" ? item.anime : false,
    by_author: surname !== null,
    provider: matchProviderOf[item.kind],
  }));
  // Each name is compared in its own branch, so the database can join on it by hashing: one pass
  // of the table for each name. Comparing the four names at once in one join made it compare every
  // title with every row of the file (5,000 rows took 36 s against 200,000 titles; this way about
  // 1 s, and 0.06 s against 5,000 titles; ADR-072).
  const name = (form: SQL) => sql`immutable_unaccent(lower(${form}))`;
  const byName = (form: SQL) => sql`
    SELECT x.key, m.id FROM x
    JOIN media_items m ON ${name(form)} = x.name AND ${sharedTitleSql("m")}
     AND ${adultShownSql("m", null)}`;
  const { rows: found } = (await db.execute(sql`
    WITH x AS (
      SELECT key, kind, year, anime, by_author, provider, ${name(sql`title`)} AS name
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS r(key text, title text, kind text, year int, anime boolean, by_author boolean, provider text)
    ),
    named AS (
      ${byName(sql`m.title`)}
      UNION ${byName(sql`m.original_title`)}
      UNION ${byName(sql`m."titles"->>'es'`)}
      UNION ${byName(sql`m."titles"->>'en'`)}
    )
    SELECT x.key, x.provider, m.id, m.year, m.creators, min(e.external_id) AS external_id
    FROM named n
    JOIN x ON x.key = n.key
    JOIN media_items m
      ON m.id = n.id
     AND ${sharedTitleSql("m")}
     AND CASE x.kind
       WHEN 'book' THEN x.by_author OR m.year = x.year
       WHEN 'manga' THEN m.year = x.year
       ELSE m.year = x.year AND (NOT x.anime OR m.type = 'anime')
     END
    -- The catalog of the id says the kind of a book or a manga: only Open Library has books, and
    -- only MangaDex has manga.
    JOIN media_external_ids e
      ON e.media_id = m.id
     AND e.provider = x.provider::external_provider
     AND (x.kind NOT IN ('movie', 'tv') OR e.external_id LIKE x.kind || '/%')
    GROUP BY x.key, x.provider, m.id, m.year, m.creators
  `)) as RawRows;

  const candidates = new Map<string, RawRows["rows"]>();
  for (const row of found) {
    const key = String(row.key);
    candidates.set(key, [...(candidates.get(key) ?? []), row]);
  }
  const answer = new Map<string, Found>();
  for (const { item, surname } of asked) {
    let fits = candidates.get(item.key) ?? [];
    if (surname !== null) {
      fits = fits.filter((row) =>
        creatorsOf(row.creators).some((who) => surnameOf(who) === surname),
      );
      const inYear = fits.filter((row) => Number(row.year) === item.year);
      if (fits.length > 1 && inYear.length > 0) fits = inYear;
    }
    const [only, other] = fits;
    if (only && !other) {
      answer.set(item.key, {
        provider: matchProviderOf[item.kind],
        id: String(only.external_id),
      });
    }
  }
  return answer;
}

/** The creators saved with a title, or none when the column holds anything but a list of names. */
const creatorsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((who): who is string => typeof who === "string")
    : [];

/** One entry ready to be written, after the rules of `normalizeImported`. */
export type EntryToWrite = {
  mediaId: string;
  status: string;
  progress: number;
  progressUnit: "pages" | "chapters" | "volumes" | null;
  progressTotal: number | null;
  score: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  notes: string | null;
  /** Used only when the entry is new; an existing entry keeps its own. */
  visibility: "public" | "friends" | "private";
  /** Used only when the entry is new, like the visibility; an existing entry keeps its own (SAG-101). */
  notifyNewEpisodes: boolean;
  /** Used only when the entry is new, like the visibility; an existing entry keeps its own (SAG-112). */
  favoritedAt: string | null;
  /**
   * The place of the favorite on the profile, from 0 (SAG-275). Used only when the entry is new and
   * no other entry of the person holds that place; an existing entry keeps its own.
   */
  favoriteRank: number | null;
  viewings: {
    startedOn: string | null;
    finishedOn: string | null;
    notes: string | null;
  }[];
};

/**
 * Writes the entries of this person with their earlier viewings, in one statement, so a file is
 * imported whole or not at all. A new entry gets the visibility it comes with (the caller passes
 * `private` unless the person asked to keep the file's), and an existing entry keeps the one it
 * has. An entry the person already has stays as it is, unless
 * `replace` is true: then its fields and its viewings are replaced by those of the file.
 * Returns how many entries were added and how many were replaced. `mediaId` must come from
 * `lookupTitles`, never from the file, and must not repeat. Nothing is written for an account that
 * was erased, whenever the caller last looked: the condition is in this statement (SAG-367).
 */
export async function writeEntries(
  db: ProfileDb,
  userId: string,
  entries: readonly EntryToWrite[],
  replace: boolean,
): Promise<{ added: number; replaced: number }> {
  if (entries.length === 0) return { added: 0, replaced: 0 };
  const payload = JSON.stringify(
    entries.map((entry) => ({
      media_id: entry.mediaId,
      status: entry.status,
      progress: entry.progress,
      progress_unit: entry.progressUnit,
      progress_total: entry.progressTotal,
      score: entry.score,
      started_at: entry.startedAt,
      finished_at: entry.finishedAt,
      notes: entry.notes,
      visibility: entry.visibility,
      notify_new_episodes: entry.notifyNewEpisodes,
      favorited_at: entry.favoritedAt,
      favorite_rank: entry.favoriteRank,
      viewings: entry.viewings.map((viewing) => ({
        started_on: viewing.startedOn,
        finished_on: viewing.finishedOn,
        notes: viewing.notes,
      })),
    })),
  );
  const onConflict = replace
    ? sql`DO UPDATE SET status = EXCLUDED.status, progress = EXCLUDED.progress,
          progress_unit = EXCLUDED.progress_unit, progress_total = EXCLUDED.progress_total,
          score = EXCLUDED.score, started_at = EXCLUDED.started_at,
          finished_at = EXCLUDED.finished_at, notes = EXCLUDED.notes, updated_at = clock_timestamp()`
    : sql`DO NOTHING`;
  const { rows } = (await db.execute(sql`
    WITH owner AS (
      -- The queue claims its rows minutes before it writes, and the erasure keeps the row of the
      -- account, so the foreign key would let the entries in (SAG-367). The lock makes this
      -- statement wait for an erasure that has started and read the row again once it ends.
      SELECT id FROM users WHERE id = ${userId}::uuid AND deleted_at IS NULL FOR SHARE
    ),
    input AS (
      SELECT x.*,
             -- A file edited by hand can give two entries one place: the first new one by id keeps
             -- it. An entry the person already has keeps its own place, so it takes no turn.
             row_number() OVER (
               PARTITION BY x.favorite_rank, EXISTS (
                 SELECT 1 FROM library_entries had
                 WHERE had.user_id = ${userId}::uuid AND had.media_id = x.media_id
               )
               ORDER BY x.media_id
             ) AS rank_turn
      FROM jsonb_to_recordset(${payload}::jsonb) AS x(
        media_id uuid, status text, progress int, progress_unit text, progress_total int,
        score int, started_at date, finished_at date, notes text, visibility text,
        notify_new_episodes boolean, favorited_at timestamptz, favorite_rank int, viewings jsonb
      )
    ),
    written AS (
      INSERT INTO library_entries
        (user_id, media_id, status, progress, progress_unit, progress_total, score, started_at,
         finished_at, notes, visibility, notify_new_episodes, favorited_at, favorite_rank)
      SELECT ${userId}::uuid, media_id, status::library_status, progress, progress_unit,
             progress_total, score, started_at, finished_at, notes, visibility::privacy_level,
             coalesce(notify_new_episodes, true),
             -- A time from the future in a file edited by hand would keep the title first forever.
             -- Not least(): it skips a null and would mark every entry of the file.
             CASE WHEN favorited_at > now() THEN now() ELSE favorited_at END,
             -- A place on the profile only for a favorite, and only while no entry of the person
             -- holds it: a queued import writes in several statements (SAG-275).
             CASE WHEN favorited_at IS NOT NULL AND favorite_rank IS NOT NULL AND rank_turn = 1
                    AND NOT EXISTS (
                      SELECT 1 FROM library_entries held
                      WHERE held.user_id = ${userId}::uuid AND held.favorite_rank = input.favorite_rank
                    )
                  THEN favorite_rank END
      FROM input
      WHERE EXISTS (SELECT 1 FROM owner)
      ON CONFLICT ON CONSTRAINT library_entries_user_media_unique ${onConflict}
      RETURNING id, media_id, (xmax = 0) AS added
    ),
    cleared AS (
      DELETE FROM library_viewings
      WHERE entry_id IN (SELECT id FROM written WHERE NOT added)
      RETURNING 1
    ),
    viewings AS (
      INSERT INTO library_viewings (entry_id, started_on, finished_on, notes)
      SELECT w.id, v.started_on, v.finished_on, v.notes
      FROM written w
      JOIN input i ON i.media_id = w.media_id
      CROSS JOIN LATERAL jsonb_to_recordset(i.viewings)
        AS v(started_on date, finished_on date, notes text)
      RETURNING 1
    )
    SELECT count(*) FILTER (WHERE added)::int AS added,
           count(*) FILTER (WHERE NOT added)::int AS replaced
    FROM written
  `)) as RawRows;
  return {
    added: Number(rows[0]?.added ?? 0),
    replaced: Number(rows[0]?.replaced ?? 0),
  };
}
