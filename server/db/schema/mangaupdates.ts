import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  smallint,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { maxVolumeCount } from "../../providers/volume-count";
import { mediaItems } from "./media";

const mostVolumes = sql.raw(String(maxVolumeCount));

/**
 * The number of volumes of a manga, as MangaUpdates says it (SAG-327, ADR-080). The series id comes
 * from MangaDex (`media_items.cross_ids->>'mangaupdates'`); the row says what MangaUpdates answered
 * for it. MangaUpdates asks to be credited (the credits page does). The row is catalog data, not a
 * person's, so the account erasure does not touch it.
 */
export const mediaMangaupdates = pgTable(
  "media_mangaupdates",
  {
    mediaId: uuid("media_id")
      .primaryKey()
      .references(() => mediaItems.id, { onDelete: "cascade" }),
    // The id of the series that was asked about. When MangaDex gives another one, it is asked again.
    seriesId: bigint("series_id", { mode: "number" }).notNull(),
    // Null: MangaUpdates gave no number of volumes (a webtoon counts chapters), or never answered.
    volumeCount: smallint("volume_count"),
    // The volumes are all out ("24 Volumes (Complete)"): the series is not asked about again.
    final: boolean("final").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // When the series is asked about again: in 30 days, or a day after a call that failed.
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull(),
    // The last volume people were told about (SAG-103, ADR-082). Null: not set yet for this series,
    // so the hourly job takes the count as it is, with no alert, and only a later rise is news.
    announcedCount: smallint("announced_count"),
  },
  (t) => [
    check(
      "media_mangaupdates_volume_count_check",
      sql`${t.volumeCount} is null or ${t.volumeCount} between 1 and ${mostVolumes}`,
    ),
    check(
      "media_mangaupdates_announced_count_check",
      sql`${t.announcedCount} is null or ${t.announcedCount} between 1 and ${mostVolumes}`,
    ),
    check("media_mangaupdates_series_id_check", sql`${t.seriesId} > 0`),
    index("media_mangaupdates_check_idx").on(t.nextCheckAt),
  ],
);
