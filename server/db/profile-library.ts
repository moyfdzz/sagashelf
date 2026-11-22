import { sql } from "drizzle-orm";
import { z } from "zod";

import type { SqlExecutor } from "./clerk-sync";
import { adultShownSql, localizedTitleSql, titleShownSql } from "./titles";
import { libraryTypes, type LibraryType } from "../library/schema";
import type { Locale } from "../providers/types";
import {
  visibleLevels,
  type Level,
  type Relationship,
} from "../social/can-view";

/**
 * What the library of a person shows on their profile to somebody else (SAG-107, ADR-031). Only
 * entries that `canView` lets the viewer see are read: the level of each entry and the level of the
 * profile are given to it, and **the filter is in the query**, so an entry the viewer may not see
 * never leaves the database. The notes of an entry are not read at all: they are private to their
 * owner, whatever the level of the entry.
 */

/**
 * The sections of the profile, in the order they are shown: the favorites (SAG-112, of any status,
 * the newest marked first), then three statuses (the newest changed first).
 */
export const profileSectionKeys = [
  "favorites",
  "in_progress",
  "planned",
  "completed",
] as const;

export type ProfileSectionKey = (typeof profileSectionKeys)[number];

const isProfileSectionKey = (value: string): value is ProfileSectionKey =>
  (profileSectionKeys as readonly string[]).includes(value);

// Each entry is read once for its status and once more when it is a favorite, so one window gives
// every section its own order and count. An entry of a status with no section (paused, dropped)
// is only in the favorites.
const sectionsOfEntry = sql`CROSS JOIN LATERAL (VALUES (le.status::text),
  (CASE WHEN le.favorited_at IS NOT NULL THEN 'favorites' END)) AS s(section)`;

// The favorites by when they were marked; the statuses by when the entry last changed.
const sectionOrderKey = sql`(CASE WHEN s.section = 'favorites' THEN le.favorited_at ELSE le.updated_at END)`;

/** How many entries of each section the profile shows. */
export const entriesPerSection = 12;

export type ProfileEntry = {
  mediaId: string;
  title: string;
  type: string;
  year: number | null;
  imageUrl: string | null;
  score: number | null;
};

export type ProfileSection = { total: number; entries: ProfileEntry[] };

export type ProfileSections = Record<ProfileSectionKey, ProfileSection>;

const empty = (): ProfileSections => ({
  favorites: { total: 0, entries: [] },
  in_progress: { total: 0, entries: [] },
  planned: { total: 0, entries: [] },
  completed: { total: 0, entries: [] },
});

// `type` stays a string on purpose: a title a person made for themselves has the type `custom`,
// which is not a `LibraryType`, and it must still be listed (under "all").
const toEntry = (row: Record<string, unknown>): ProfileEntry => ({
  mediaId: String(row.media_id),
  title: String(row.title),
  type: String(row.type),
  year: row.year === null ? null : Number(row.year),
  imageUrl: row.image_url === null ? null : String(row.image_url),
  score: row.score === null ? null : Number(row.score),
});

// The two JSON values of the page query, checked where they come out of the database.
const countsByType = z.record(z.string(), z.coerce.number());
const entryRows = z.array(z.record(z.string(), z.unknown()));

/**
 * The sections "favorites", "watching or reading now", "want to watch or read" and "completed" of a
 * profile, as the viewer may see them: a few of each, newest first, and how many there are in all.
 * Ask for it only after `findProfile` said `full`.
 */
export async function getProfileSections(
  db: SqlExecutor,
  ownerId: string,
  profileLevel: Level,
  relationship: Relationship,
  viewerId: string | null,
  locale: Locale,
): Promise<ProfileSections> {
  const allowed = visibleLevels(relationship, profileLevel);
  const sections = empty();
  if (allowed.length === 0) return sections;

  const { rows } = await db.execute(sql`
    SELECT * FROM (
      SELECT le.media_id, ${localizedTitleSql("m", locale)} AS title, m.type::text AS type,
             m.year, m.image_url, s.section, le.score,
             row_number() OVER (
               PARTITION BY s.section ORDER BY ${sectionOrderKey} DESC, le.id
             ) AS rn,
             count(*) OVER (PARTITION BY s.section)::int AS total
      FROM library_entries le
      JOIN media_items m ON m.id = le.media_id
      ${sectionsOfEntry}
      WHERE le.user_id = ${ownerId}::uuid
        AND ${titleShownSql("m", relationship)}
        AND ${adultShownSql("m", viewerId)}
        AND s.section IN (${sql.join(
          profileSectionKeys.map((key) => sql`${key}`),
          sql`, `,
        )})
        AND le.visibility::text IN (${sql.join(
          allowed.map((level) => sql`${level}`),
          sql`, `,
        )})
    ) ranked
    WHERE ranked.rn <= ${entriesPerSection}::int
    ORDER BY ranked.section, ranked.rn
  `);

  for (const row of rows) {
    const key = String(row.section);
    if (!isProfileSectionKey(key)) continue;
    const section = sections[key];
    section.total = Number(row.total);
    section.entries.push(toEntry(row));
  }
  return sections;
}

/** Titles in one page of a section (SAG-127). */
export const entriesPerPage = 24;

/** The last page of a section that can be asked for, the same limit as the lists of people. */
export const maxSectionPage = 100;

export type ProfileSectionCounts = Record<"all" | LibraryType, number>;

export type ProfileSectionPage = {
  entries: ProfileEntry[];
  hasMore: boolean;
  /** How many titles of the section the viewer may see, in all and of each type. */
  counts: ProfileSectionCounts;
};

const noCounts = (): ProfileSectionCounts => ({
  all: 0,
  anime: 0,
  movie: 0,
  series: 0,
  book: 0,
  manga: 0,
});

/**
 * One page of one section of a profile (SAG-127), with the same rule as `getProfileSections`: only
 * the levels `canView` allows are read, in the query, so the entries and the counts hold nothing
 * the viewer may not see. The notes are not read. In the same order as `getProfileSections`. A title of a type with
 * no tab of its own is only under "all". Ask for it only after the viewer may see the profile.
 */
export async function getProfileSectionPage(
  db: SqlExecutor,
  ownerId: string,
  profileLevel: Level,
  relationship: Relationship,
  viewerId: string | null,
  query: {
    status: ProfileSectionKey;
    type: LibraryType | null;
    page: number;
    locale: Locale;
  },
): Promise<ProfileSectionPage> {
  const allowed = visibleLevels(relationship, profileLevel);
  if (allowed.length === 0) {
    return { entries: [], hasMore: false, counts: noCounts() };
  }

  const page = Math.min(
    Math.max(1, Math.floor(query.page) || 1),
    maxSectionPage,
  );
  const offset = (page - 1) * entriesPerPage;
  const { rows } = await db.execute(sql`
    WITH visible AS (
      SELECT le.id, le.media_id, le.score, ${sectionOrderKey} AS sort_at,
             ${localizedTitleSql("m", query.locale)} AS title, m.type::text AS type,
             m.year, m.image_url
      FROM library_entries le
      JOIN media_items m ON m.id = le.media_id
      ${sectionsOfEntry}
      WHERE le.user_id = ${ownerId}::uuid
        AND ${titleShownSql("m", relationship)}
        AND ${adultShownSql("m", viewerId)}
        AND s.section = ${query.status}
        AND le.visibility::text IN (${sql.join(
          allowed.map((level) => sql`${level}`),
          sql`, `,
        )})
    ),
    shown AS (
      SELECT * FROM visible
      ${query.type ? sql`WHERE type = ${query.type}` : sql``}
      ORDER BY sort_at DESC, id
      LIMIT ${entriesPerPage + 1}::int OFFSET ${offset}::int
    )
    SELECT
      (SELECT jsonb_object_agg(type, n)
       FROM (SELECT type, count(*)::int AS n FROM visible GROUP BY type) by_type) AS counts,
      (SELECT jsonb_agg(
         jsonb_build_object(
           'media_id', media_id, 'title', title, 'type', type,
           'year', year, 'image_url', image_url, 'score', score
         ) ORDER BY sort_at DESC, id
       ) FROM shown) AS entries
  `);

  const found = countsByType.parse(rows[0]?.counts ?? {});
  const counts = noCounts();
  counts.all = Object.values(found).reduce((sum, n) => sum + n, 0);
  for (const type of libraryTypes) counts[type] = found[type] ?? 0;

  const entries = entryRows.parse(rows[0]?.entries ?? []);
  return {
    entries: entries.slice(0, entriesPerPage).map(toEntry),
    hasMore: entries.length > entriesPerPage,
    counts,
  };
}
