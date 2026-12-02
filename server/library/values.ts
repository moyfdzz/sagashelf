// The values of the library that pages draw: plain data, no Zod. The schemas that read forms
// and addresses are in `schema.ts`, which only actions and loaders import, so Zod stays out of the
// browser (SAG-314).

import { formBytesFor } from "../http/form-text";

export const libraryStatuses = [
  "planned",
  "in_progress",
  "completed",
  "paused",
  "dropped",
] as const;
export type LibraryStatus = (typeof libraryStatuses)[number];

export const visibilityLevels = ["public", "friends", "private"] as const;
export type Visibility = (typeof visibilityLevels)[number];

export const notesMaxLength = 2000;
export const viewingNotesMaxLength = 500;
/**
 * The forms of the editor of an entry: the notes in emoji, and room for the short fields. The notes of
 * a viewing are shorter and go in a form of their own (SAG-299).
 */
export const maxEntryFormBytes = formBytesFor(notesMaxLength, 1024);
/** More episodes than any series has: a typo does not reach the database as a huge number. */
export const progressMax = 100_000;

/** What the progress of a book or a manga counts. Series and movies count episodes instead. */
export const progressUnits = ["pages", "chapters", "volumes"] as const;
export type ProgressUnit = (typeof progressUnits)[number];

/** The units a person can pick for a kind of title: none for those whose total is in the catalog. */
export function progressUnitsFor(type: string): readonly ProgressUnit[] {
  if (type === "book") return ["pages"];
  if (type === "manga") return ["chapters", "volumes"];
  return [];
}

/**
 * How many favorites a person can pin to their profile (SAG-275): the places of its section. Here
 * and not next to the queries, so the import file can read it without the schema of the database.
 */
export const pinnedFavoritesLimit = 12;

/** The words `?notice=` may carry back to that page after a form. */
export const favoriteOrderNotices = [
  "moved",
  "unpinned",
  "gone",
  "conflict",
] as const;
export type FavoriteOrderNotice = (typeof favoriteOrderNotices)[number];

export const asFavoriteOrderNotice = (
  value: string | null,
): FavoriteOrderNotice | null =>
  favoriteOrderNotices.find((notice) => notice === value) ?? null;

export const sortOptions = ["recent", "title", "score", "year"] as const;
export type LibrarySort = (typeof sortOptions)[number];

/** How many entries one section of the library shows on a page. */
export const pageSize = 12;

/** The sections of the library page, in the order they are shown. */
export const sectionOrder = [
  "in_progress",
  "planned",
  "paused",
  "dropped",
  "completed",
] as const satisfies readonly LibraryStatus[];

/**
 * Every section of the library page: the favorites first (SAG-112), then one for each status. A
 * favorite is also in the section of its status.
 */
export const librarySections = ["favorites", ...sectionOrder] as const;
export type LibrarySectionKey = (typeof librarySections)[number];

export const libraryTypes = [
  "anime",
  "movie",
  "series",
  "book",
  "manga",
] as const;
export type LibraryType = (typeof libraryTypes)[number];

export const libraryViews = ["covers", "titles", "grid"] as const;
export type LibraryView = (typeof libraryViews)[number];

/** The longest text the search box accepts. */
export const searchMaxLength = 100;

/** The way the library is drawn is kept in a cookie, so it works without JavaScript. */
export const libraryViewCookie = "libraryView";
export const defaultLibraryView: LibraryView = "covers";
