import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../server/db/schema";
import { libraryEntries } from "../server/db/schema";
import { factories } from "./test-helpers";

/** What the tests of pinned favorites share (SAG-275): an entry written by hand, and the places. */
export function pinFixtures(db: NodePgDatabase<typeof schema>) {
  const { newMedia } = factories(db);
  let counter = 0;
  const at = (iso: string) => new Date(iso);

  /** One entry of a person with its own title, written by hand. A favorite unless told otherwise. */
  async function entry(
    userId: string,
    values: Partial<typeof libraryEntries.$inferInsert> & {
      adult?: boolean;
    } = {},
  ) {
    counter += 1;
    const { adult, ...rest } = values;
    const media = await newMedia({ title: `Title ${counter}`, adult });
    await db.insert(libraryEntries).values({
      userId,
      mediaId: media.id,
      status: "completed",
      visibility: "public",
      favoritedAt: at(
        `2026-01-${String(counter % 28 || 1).padStart(2, "0")}T00:00:00Z`,
      ),
      ...rest,
    });
    return media.id;
  }

  /** The places of a person, by title, as the database holds them. */
  async function placesOf(userId: string): Promise<Record<string, number>> {
    const rows = await db
      .select({
        mediaId: libraryEntries.mediaId,
        rank: libraryEntries.favoriteRank,
      })
      .from(libraryEntries)
      .where(
        and(
          eq(libraryEntries.userId, userId),
          sql`${libraryEntries.favoriteRank} IS NOT NULL`,
        ),
      );
    return Object.fromEntries(
      rows.map((row) => [row.mediaId, Number(row.rank)]),
    );
  }

  return { at, entry, placesOf };
}
