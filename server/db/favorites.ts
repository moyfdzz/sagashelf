import { and, eq, sql, type SQL } from "drizzle-orm";

import type { ProfileDb } from "./profile";
import { libraryEntries } from "./schema";

/**
 * The sections a library entry is drawn in (SAG-112): the one of its status, and `favorites` too when
 * it is a favorite. A `CROSS JOIN LATERAL` that reads the entry once for each, as `s(section)`, so one
 * window gives every section its own order, count and pages. The library and the profile both use
 * it; `alias` is the name the query gives to `library_entries`.
 */
export const sectionsOfEntrySql = (alias: string): SQL => {
  const entry = sql.identifier(alias);
  return sql`CROSS JOIN LATERAL (VALUES (${entry}.status::text),
    (CASE WHEN ${entry}.favorited_at IS NOT NULL THEN 'favorites' END)) AS s(section)`;
};

/**
 * Marks one title of this person's library as a favorite, or unmarks it (SAG-112, ADR-064). Marking
 * a title that is already a favorite keeps the time it was first marked, so sending the form twice
 * does not move it to the front of the profile. Like the alerts switch (SAG-101), it does not change
 * `updated_at`: the column is set to itself, because Drizzle would otherwise stamp it. The id of the
 * person is the one of the session. False when they have no such entry.
 */
export async function setEntryFavorite(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  favorite: boolean,
): Promise<boolean> {
  const updated = await db
    .update(libraryEntries)
    .set({
      favoritedAt: favorite
        ? sql`coalesce(${libraryEntries.favoritedAt}, now())`
        : null,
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
