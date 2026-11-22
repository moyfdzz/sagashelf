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
 * person made for themselves (`custom`) never does (SAG-196). The schema says a custom title is
 * private until its owner shares it and a moderator approves it, but nothing writes or reads that
 * state yet, so the rule is the type. When SAG-19 adds the writer, change it here and every query
 * follows. `alias` is the table name or alias of `media_items` in the query. A query that lets the
 * owner see their own custom titles says so next to this fragment (see `addListItem`).
 */
export const sharedTitleSql = (alias: string) =>
  sql`${sql.raw(alias)}.type <> 'custom'`;

/**
 * The same rule for a page of a person's profile: the owner looking at their own page sees their
 * own custom titles, everybody else goes through `sharedTitleSql`. Written as SQL words, not a
 * bound parameter (the Neon driver cannot be tried locally).
 */
export const titleShownSql = (alias: string, relationship: Relationship) =>
  relationship === "owner" ? sql`true` : sharedTitleSql(alias);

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
