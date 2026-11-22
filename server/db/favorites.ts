import { and, eq, sql } from "drizzle-orm";

import type { ProfileDb } from "./profile";
import { libraryEntries } from "./schema";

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
