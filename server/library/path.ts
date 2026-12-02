import type { LibraryQuery } from "./schema";
import {
  librarySections,
  type LibrarySectionKey,
  type LibraryType,
  type LibraryView,
} from "./values";

export type Change = {
  /** `null` is the tab with every type. */
  type?: LibraryType | null;
  view?: LibraryView;
  /** Drops the search, the filters and the sort. The tab and the view stay. */
  clear?: boolean;
  /** One section goes to another page; the other sections stay where they are. */
  section?: { status: LibrarySectionKey; page: number };
  /** Drops the exact score and keeps the rest of the filters. */
  unrate?: boolean;
  /** Drops the genre and keeps the rest of the filters. */
  ungenre?: boolean;
  /** Keeps the page of every section. Without it (and without `section`) they all go to the first. */
  keepPages?: boolean;
};

/**
 * The address of the library with the search and the filters kept. Changing the tab or the view
 * sends every section back to its first page; changing the page of one section keeps the rest.
 */
export function libraryPath(
  query: LibraryQuery,
  pages: Record<LibrarySectionKey, number>,
  change: Change = {},
): string {
  const params = new URLSearchParams();
  const type = change.type === undefined ? query.type : change.type;
  if (type) params.set("type", type);
  if (!change.clear) {
    if (query.q) params.set("q", query.q);
    if (query.year) params.set("year", String(query.year));
    if (query.score) params.set("score", String(query.score));
    if (query.rated && !change.unrate) params.set("rated", String(query.rated));
    if (query.genre && !change.ungenre) params.set("genre", query.genre);
    if (query.visibility) params.set("visibility", query.visibility);
    if (query.sort !== "recent") params.set("sort", query.sort);
  }
  const view = change.view ?? query.view;
  if (view) params.set("view", view);
  if (change.section || change.keepPages) {
    for (const status of librarySections) {
      const page =
        change.section && status === change.section.status
          ? change.section.page
          : pages[status];
      if (page > 1) params.set(`${status}_page`, String(page));
    }
  }
  const text = params.toString();
  return text ? `/library?${text}` : "/library";
}
