import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { adultShownSql, sharedTitleSql } from "./titles";
import { type Genre, isGenre } from "../providers/genres";
import type { MediaKind, MediaStatus, ProviderId } from "../providers/types";
import type { LocalizedText } from "./schema/shared";
import {
  readVolumeCount,
  type VolumeCount,
  volumeCountSql,
} from "./volume-counts";

type MediaEpisode = {
  number: number;
  title: string | null;
  airDate: string | null;
};

type MediaSeason = {
  number: number;
  title: string | null;
  airDate: string | null;
  episodes: MediaEpisode[];
};

/** One title as the detail page shows it. */
export type MediaDetail = {
  id: string;
  type: MediaKind;
  title: string;
  /** The title in each language we hold. Read it with `pickTitle`. */
  titles: LocalizedText;
  originalTitle: string | null;
  year: number | null;
  creators: string[];
  /** The genres of our list, in the order they were saved; empty when none is known yet. */
  genres: Genre[];
  synopsis: LocalizedText;
  imageUrl: string | null;
  status: MediaStatus;
  fetchedAt: Date;
  provider: ProviderId;
  externalId: string;
  seasons: MediaSeason[];
  /** The number of volumes of a manga and its source (SAG-68); null for any other title or none known. */
  volumes: VolumeCount | null;
  /** Rated adult by its source (SAG-70): only a viewer who turned it on gets here at all. */
  adult: boolean;
};

type PartRow = {
  kind: string;
  number: number;
  title: string | null;
  air_date: string | null;
  season: number | null;
};

/**
 * One title with its first external id and its seasons and episodes, or null when there is none
 * (or when it is a `custom` title: those are private and have no public page, or an adult one
 * that `viewerId`, null for a visitor, has not turned on).
 */
export async function getMediaDetail(
  db: SqlExecutor,
  id: string,
  viewerId: string | null,
): Promise<MediaDetail | null> {
  const { rows } = await db.execute(sql`
    SELECT m.id, m.type::text AS type, m.title, m.titles, m.original_title, m.year, m.creators,
           m.genres, m.synopsis,
           m.image_url, m.status::text AS status, m.fetched_at, m.adult,
           e.provider::text AS provider, e.external_id,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'kind', p.kind::text, 'number', p.number, 'title', p.title,
                      'air_date', p.air_date::text, 'season', s.number)
                    ORDER BY (p.kind = 'episode'), s.number NULLS FIRST, p.number)
             FROM media_parts p LEFT JOIN media_parts s ON s.id = p.parent_id
             WHERE p.media_id = m.id
           ), '[]'::jsonb) AS parts,
           ${volumeCountSql("m")} AS volumes
    FROM media_items m
    JOIN LATERAL (
      SELECT provider, external_id FROM media_external_ids
      WHERE media_id = m.id ORDER BY created_at LIMIT 1
    ) e ON true
    WHERE m.id = ${id}::uuid AND ${sharedTitleSql("m")} AND ${adultShownSql("m", viewerId)}
  `);
  const row = rows[0];
  if (!row) return null;

  const parts = row.parts as PartRow[];
  const seasons: MediaSeason[] = parts
    .filter((part) => part.kind === "season")
    .map((part) => ({
      number: part.number,
      title: part.title,
      airDate: part.air_date,
      episodes: [],
    }));
  for (const part of parts) {
    if (part.kind !== "episode") continue;
    seasons
      .find((season) => season.number === part.season)
      ?.episodes.push({
        number: part.number,
        title: part.title,
        airDate: part.air_date,
      });
  }

  return {
    id: String(row.id),
    type: row.type as MediaKind,
    title: String(row.title),
    titles: (row.titles as LocalizedText | null) ?? {},
    originalTitle: (row.original_title as string | null) ?? null,
    year: (row.year as number | null) ?? null,
    creators: (row.creators as string[] | null) ?? [],
    // A key that is no longer in the list (a genre taken out later) is not shown.
    genres: ((row.genres as unknown[] | null) ?? []).filter(isGenre),
    synopsis: (row.synopsis as LocalizedText) ?? {},
    imageUrl: (row.image_url as string | null) ?? null,
    status: row.status as MediaStatus,
    fetchedAt: new Date(String(row.fetched_at)),
    provider: row.provider as ProviderId,
    externalId: String(row.external_id),
    seasons,
    volumes: readVolumeCount(row.volumes),
    adult: row.adult === true,
  };
}

/**
 * The title that holds this source id, or null when we do not hold it yet. `shown` is false for an
 * adult title that `viewerId` (null for a visitor) has not turned on (SAG-70): the caller answers
 * as for a title it may not see, and never asks the provider for a title we already hold.
 */
export async function findMediaByExternalId(
  db: SqlExecutor,
  provider: string,
  externalId: string,
  viewerId: string | null,
): Promise<{
  id: string;
  type: MediaKind;
  title: string;
  shown: boolean;
} | null> {
  const { rows } = await db.execute(sql`
    SELECT m.id, m.type::text AS type, m.title, ${adultShownSql("m", viewerId)} AS shown
    FROM media_external_ids e JOIN media_items m ON m.id = e.media_id
    WHERE e.provider = ${provider}::external_provider AND e.external_id = ${externalId}
      AND ${sharedTitleSql("m")}
  `);
  const row = rows[0];
  return row
    ? {
        id: String(row.id),
        type: row.type as MediaKind,
        title: String(row.title),
        shown: row.shown === true,
      }
    : null;
}
