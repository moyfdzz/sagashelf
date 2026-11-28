import { sql, type SQL } from "drizzle-orm";

import type { Locale } from "../providers/types";
import type { Relationship } from "../social/can-view";
import type { LocalizedText } from "./schema/shared";

/**
 * The title in the language of the visitor as SQL, falling back to the title saved last. `alias`
 * is the table name or alias in the query. An empty text counts as missing.
 */
export const localizedTitleSql = (alias: string, locale: Locale) =>
  sql<string>`coalesce(nullif(${sql.raw(alias)}.titles->>${locale}::text, ''), ${sql.raw(alias)}.title)`;

/**
 * The one rule for "this title may come out of a query that shows it to somebody": a title that a
 * person made for themselves (`custom`) never does (SAG-196). The feed, the search, the favorites
 * of the site, the reviews and every other shared page use it, so a custom title never reaches
 * them, approved or not: it has no page of its own (SAG-19). `alias` is the table name or alias of
 * `media_items` in the query. A query that lets the owner see their own custom titles says so next
 * to this fragment (see `addListItem`).
 */
export const sharedTitleSql = (alias: string) =>
  sql`${sql.raw(alias)}.type <> 'custom'`;

/**
 * A custom title its owner suggested and a moderator approved (SAG-19): the only kind whose text
 * others may read, and only where a profile shows it (`titleShownSql`). Private, waiting and
 * rejected ones never.
 */
const approvedCustomSql = (alias: string) => sql`EXISTS (
  SELECT 1 FROM custom_entries approved_custom
  WHERE approved_custom.media_id = ${sql.raw(alias)}.id
    AND approved_custom.visibility = 'public'
    AND approved_custom.moderation_state = 'approved'
)`;

/**
 * The same rule for a page of a person's profile (its sections and its lists): the owner looking
 * at their own page sees their own custom titles; everybody else sees the catalog titles and the
 * custom ones that were approved, drawn as text with no link (`listTitleView`, `posterCard`).
 * Written as SQL words, not a bound parameter (the Neon driver cannot be tried locally).
 */
export const titleShownSql = (alias: string, relationship: Relationship) =>
  relationship === "owner"
    ? sql`true`
    : sql`(${sharedTitleSql(alias)} OR ${approvedCustomSql(alias)})`;

/**
 * Whether the title is one a person made for themselves (SAG-19), as a column to read: such a title
 * has no page of its own and cannot be reviewed. Not a filter: filtering is `sharedTitleSql`.
 */
export const isCustomSql = (alias: string) => sql<boolean>`EXISTS (
  SELECT 1 FROM custom_entries custom_row WHERE custom_row.media_id = ${sql.raw(alias)}.id
)`;

/**
 * The kind of story of a title, as text: its type, or for a custom title the kind its owner chose
 * (SAG-19). The library of the owner reads this to label, filter and count progress, so a custom
 * series counts episodes like any other. Never use it to build a link: a custom title has no page.
 */
export const kindSql = (alias: string) =>
  sql<string>`coalesce((
    SELECT custom_kind.kind::text FROM custom_entries custom_kind
    WHERE custom_kind.media_id = ${sql.raw(alias)}.id
  ), ${sql.raw(alias)}.type::text)`;

/**
 * The one rule for adult material (SAG-70, ADR-058): a title its source rates as adult comes out
 * of a query only for a person who turned it on in their settings. What counts is always the
 * setting of the person who is looking, never the one of the person who saved the title, so an
 * adult title in somebody's library is not shown to a visitor of their profile. `viewer` is the id
 * of that person, a SQL expression for it when each row has its own (the owner of an entry in a
 * job), or null for a visitor and for a page that is the same for everybody. The setting is read
 * from `users` in the query itself, so a loader never has to pass it and it is never stale.
 * `alias` is the table name or alias of `media_items` in the query.
 */
export const adultShownSql = (alias: string, viewer: string | SQL | null) => {
  const adult = sql`${sql.raw(alias)}.adult`;
  if (viewer === null) return sql`NOT ${adult}`;
  const id = typeof viewer === "string" ? sql`${viewer}::uuid` : viewer;
  return sql`(NOT ${adult} OR EXISTS (
    SELECT 1 FROM users adult_viewer
    WHERE adult_viewer.id = ${id} AND adult_viewer.adult_content_at IS NOT NULL
  ))`;
};

/** The same rule for a row that is already in memory. */
export const pickTitle = (
  row: { title: string; titles: LocalizedText },
  locale: Locale,
): string => row.titles[locale] || row.title;
