import { sql } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import { adultShownSql, sharedTitleSql } from "./titles";
import type { LocalizedText } from "./schema/shared";
import { mediaMatchesItem } from "./wikidata-store";
import {
  isWikidataFormat,
  type WikidataFormat,
} from "../providers/wikidata/map";
import type { MediaKind } from "../providers/types";
import { localQueryForms } from "../search/normalize";

/** What the sync has to do for the curated sagas: the ones to save and the items to describe. */
export type SagaSyncWork = { changedSlugs: string[]; missingQids: string[] };

/**
 * The curated sagas whose entry changed since they were saved, and the items of their members
 * that the members query has not described yet (no year). One query, so a run with nothing to do
 * costs one subrequest. A saga that an administrator edited, or that Wikidata suggested, belongs to
 * the screen (SAG-92): the file never saves it again, nor one an administrator deleted (SAG-312). The works to describe are those of every
 * saga, so one an administrator added by hand is described too.
 */
export async function findSagaSyncWork(
  db: SqlExecutor,
  sagas: readonly { slug: string; hash: string }[],
  qids: readonly string[],
): Promise<SagaSyncWork> {
  const { rows } = await db.execute(sql`
    SELECT 'saga' AS kind, x.slug AS value
    FROM jsonb_to_recordset(${JSON.stringify(sagas)}::jsonb) AS x(slug text, hash text)
    LEFT JOIN sagas s ON s.slug = x.slug
    WHERE (s.id IS NULL OR s.origin = 'file') AND s.source_hash IS DISTINCT FROM x.hash
      -- A saga an administrator deleted does not come back from the file (SAG-312).
      AND NOT EXISTS (
        SELECT 1 FROM deleted_sagas d WHERE d.slug = x.slug AND d.origin <> 'wikidata'
      )
    UNION ALL
    SELECT 'item', q.qid
    FROM (
      SELECT jsonb_array_elements_text(${JSON.stringify(qids)}::jsonb) AS qid
      UNION
      SELECT qid FROM saga_wikidata_members
    ) AS q
    LEFT JOIN wikidata_items i ON i.qid = q.qid
    WHERE i.details_at IS NULL
    ORDER BY 1, 2
  `);
  const valuesOf = (kind: string) =>
    rows.filter((row) => row.kind === kind).map((row) => String(row.value));
  return { changedSlugs: valuesOf("saga"), missingQids: valuesOf("item") };
}

export type SagaToSave = {
  slug: string;
  titles: { es: string; en: string };
  hash: string;
  members: readonly string[];
};

/**
 * Saves the sagas and their members in one statement: a saga is created or updated, its members
 * are added or moved to their new position, and the ones that are no longer listed are removed.
 */
export async function saveSagas(
  db: SqlExecutor,
  sagas: readonly SagaToSave[],
): Promise<void> {
  if (sagas.length === 0) return;
  const payload = JSON.stringify(
    sagas.map((saga) => ({
      slug: saga.slug,
      title: saga.titles.en,
      titles: saga.titles,
      hash: saga.hash,
      members: saga.members,
    })),
  );
  await db.execute(sql`
    WITH input AS (
      SELECT * FROM jsonb_to_recordset(${payload}::jsonb)
        AS x(slug text, title text, titles jsonb, hash text, members jsonb)
    ),
    saved AS (
      INSERT INTO sagas (slug, title, titles, source_hash)
      SELECT slug, title, titles, hash FROM input
      WHERE NOT EXISTS (
        SELECT 1 FROM deleted_sagas d WHERE d.slug = input.slug AND d.origin <> 'wikidata'
      )
      ON CONFLICT (slug) DO UPDATE SET
        title = EXCLUDED.title, titles = EXCLUDED.titles,
        source_hash = EXCLUDED.source_hash, updated_at = now()
      -- What an administrator edited, or Wikidata suggested, is never saved over (SAG-92).
      WHERE sagas.origin = 'file'
      RETURNING id, slug
    ),
    wanted AS (
      SELECT s.id AS saga_id, m.qid, (m.ord - 1)::int AS position
      FROM input i
      JOIN saved s ON s.slug = i.slug
      CROSS JOIN LATERAL jsonb_array_elements_text(i.members) WITH ORDINALITY AS m(qid, ord)
    ),
    removed AS (
      DELETE FROM saga_wikidata_members m USING saved s
      WHERE m.saga_id = s.id
        AND NOT EXISTS (SELECT 1 FROM wanted w WHERE w.saga_id = m.saga_id AND w.qid = m.qid)
      RETURNING 1
    )
    INSERT INTO saga_wikidata_members (saga_id, qid, position)
    SELECT saga_id, qid, position FROM wanted
    ON CONFLICT (saga_id, qid) DO UPDATE SET position = EXCLUDED.position, updated_at = now()
  `);
}

/** One work of a saga: what Wikidata says, and the title of our catalog when we hold it. */
export type SagaMember = {
  qid: string;
  format: WikidataFormat;
  labels: LocalizedText;
  year: number | null;
  /** The place in the story as curated, counting from 0. */
  position: number;
  media: {
    id: string;
    type: MediaKind;
    title: string;
    titles: LocalizedText;
  } | null;
};

/** A member of the saga page, with the cover of its title for the share card (SAG-236). */
export type SagaPageMember = SagaMember & {
  /** The cover as its source gave it; null without a title of ours, a cover, or for an adult one. */
  imageUrl: string | null;
};

export type SagaPage = {
  id: string;
  slug: string;
  title: string;
  titles: LocalizedText;
  members: SagaPageMember[];
};

/**
 * A saga with its members, or null when there is no such saga or none of its works has been
 * described yet (a page with no works would say nothing). Each member carries the title of our
 * catalog that it matches, unless it is an adult title that `viewerId` has not turned on: then the
 * work is listed with its name only, like a work we do not hold.
 */
export async function getSagaBySlug(
  db: SqlExecutor,
  slug: string,
  viewerId: string | null,
): Promise<SagaPage | null> {
  const { rows } = await db.execute(sql`
    SELECT s.id AS saga_id, s.slug, s.title AS saga_title, s.titles AS saga_titles,
           i.qid, i.format, i.labels, i.year, m.position,
           matched.id AS media_id, matched.type AS media_type, matched.title AS media_title,
           matched.titles AS media_titles, matched.image_url AS media_image_url
    FROM sagas s
    JOIN saga_wikidata_members m ON m.saga_id = s.id
    JOIN wikidata_items i ON i.qid = m.qid AND i.details_at IS NOT NULL
    LEFT JOIN LATERAL (
      -- Never the cover of an adult title, even for a person who sees it: the share card of the
      -- saga is for anyone the link reaches, like the page of an adult title, which has none.
      SELECT m.id, m.type::text AS type, m.title, m.titles,
             CASE WHEN m.adult THEN NULL ELSE m.image_url END AS image_url
      FROM media_items m
      WHERE ${sharedTitleSql("m")} AND ${adultShownSql("m", viewerId)} AND ${mediaMatchesItem}
      ORDER BY m.id
      LIMIT 1
    ) matched ON true
    WHERE s.slug = ${slug} AND s.status = 'published'
    ORDER BY m.position
  `);
  const first = rows[0];
  if (!first) return null;
  return {
    id: String(first.saga_id),
    slug: String(first.slug),
    title: String(first.saga_title),
    titles: (first.saga_titles as LocalizedText | null) ?? {},
    members: rows.map((row) => ({
      qid: String(row.qid),
      format: isWikidataFormat(row.format) ? row.format : "other",
      labels: (row.labels as LocalizedText | null) ?? {},
      year: typeof row.year === "number" ? row.year : null,
      position: Number(row.position),
      media: row.media_id
        ? {
            id: String(row.media_id),
            type: row.media_type as MediaKind,
            title: String(row.media_title),
            titles: (row.media_titles as LocalizedText | null) ?? {},
          }
        : null,
      imageUrl:
        typeof row.media_image_url === "string" ? row.media_image_url : null,
    })),
  };
}

/** One saga of the list: what a card says, with no work and no person's progress. */
export type SagaListItem = {
  slug: string;
  title: string;
  titles: LocalizedText;
  /** The works Wikidata has described, the ones the page of the saga lists. */
  works: number;
  formats: WikidataFormat[];
};

/** The most sagas one list or one sitemap carries. There are about 20; this is a ceiling. */
export const sagaListLimit = 500;

/**
 * The published sagas that have at least one described work (the rule of `getSagaBySlug`, so a card
 * never leads to a 404), by name. `search` is the text as typed: each form of `localQueryForms`
 * (the rule of the search of titles) is looked for in the English name and in the name of each
 * language, and the database folds both sides with the same function, without accents or capitals.
 * It is read as plain text, never as a pattern, and a text with nothing to look for lists every
 * saga. A draft is never in the answer. The list is ordered by the name in the language of the
 * reader.
 */
export async function listSagas(
  db: SqlExecutor,
  { search, locale }: { search: string; locale: "es" | "en" },
): Promise<SagaListItem[]> {
  const name = (value: ReturnType<typeof sql>) =>
    sql`immutable_unaccent(lower(${value}))`;
  const forms = localQueryForms(search);
  const found = forms.flatMap((form) =>
    [
      sql`s.title`,
      sql`coalesce(s.titles->>'es', '')`,
      sql`coalesce(s.titles->>'en', '')`,
    ].map(
      (value) => sql`strpos(${name(value)}, ${name(sql`${form}::text`)}) > 0`,
    ),
  );
  const matches = found.length === 0 ? sql`true` : sql.join(found, sql` OR `);
  const { rows } = await db.execute(sql`
    SELECT s.slug, s.title, s.titles, count(*)::int AS works,
           string_agg(DISTINCT i.format, ',' ORDER BY i.format) AS formats
    FROM sagas s
    JOIN saga_wikidata_members m ON m.saga_id = s.id
    JOIN wikidata_items i ON i.qid = m.qid AND i.details_at IS NOT NULL
    WHERE s.status = 'published'
      AND (${matches})
    GROUP BY s.id
    ORDER BY ${name(sql`coalesce(nullif(s.titles->>${locale}::text, ''), s.title)`)}, s.slug
    LIMIT ${sagaListLimit}
  `);
  return rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    titles: (row.titles as LocalizedText | null) ?? {},
    works: Number(row.works),
    formats: String(row.formats ?? "")
      .split(",")
      .filter(isWikidataFormat),
  }));
}

/** The sagas a title is part of, for the badge of its page. */
export async function getSagasOfMedia(
  db: SqlExecutor,
  mediaId: string,
): Promise<{ slug: string; title: string; titles: LocalizedText }[]> {
  const { rows } = await db.execute(sql`
    SELECT DISTINCT s.slug, s.title, s.titles
    FROM saga_wikidata_members sm
    JOIN wikidata_items i ON i.qid = sm.qid
    JOIN sagas s ON s.id = sm.saga_id
    JOIN media_items m ON m.id = ${mediaId}::uuid AND ${sharedTitleSql("m")}
    WHERE s.status = 'published' AND ${mediaMatchesItem}
    ORDER BY s.slug
  `);
  return rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    titles: (row.titles as LocalizedText | null) ?? {},
  }));
}

/** What a person has done with one title of a saga. */
export type SagaProgress = {
  status: string;
  progress: number;
  /** The units that count as the end: pages, chapters or volumes of the edition, or the episodes. */
  total: number | null;
};

/**
 * The entries of this person for these titles, with the total that tells how far they are. The
 * id of the person comes from the session. A title they do not hold is not in the answer.
 */
export async function getSagaProgress(
  db: SqlExecutor,
  userId: string,
  mediaIds: readonly string[],
): Promise<Map<string, SagaProgress>> {
  if (mediaIds.length === 0) return new Map();
  const ids = sql.join(
    mediaIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { rows } = await db.execute(sql`
    SELECT le.media_id, le.status::text AS status, le.progress,
           coalesce(le.progress_total, nullif((
             SELECT count(*)::int FROM media_parts p
             JOIN media_parts s ON s.id = p.parent_id
             WHERE p.media_id = le.media_id AND p.kind = 'episode' AND s.number > 0
           ), 0)) AS total
    FROM library_entries le
    WHERE le.user_id = ${userId}::uuid AND le.media_id IN (${ids})
  `);
  return new Map(
    rows.map((row) => [
      String(row.media_id),
      {
        status: String(row.status),
        progress: Number(row.progress),
        total: row.total === null ? null : Number(row.total),
      },
    ]),
  );
}
