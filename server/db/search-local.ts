import { sql, type SQL } from "drizzle-orm";

import type { SqlExecutor } from "./clerk-sync";
import type { Locale, MediaKind, ProviderId } from "../providers/types";
import type { LocalizedText } from "./schema/shared";
import { localQueryForms } from "../search/normalize";
import { adultShownSql, localizedTitleSql, sharedTitleSql } from "./titles";

/** A title from our own database, with how well it matched. */
export type LocalHit = {
  id: string;
  type: MediaKind;
  /** In the language of the visitor when we hold it. */
  title: string;
  originalTitle: string | null;
  /** The names in Spanish and English we hold, to tell which one the query matched (SAG-49). */
  titles: LocalizedText;
  year: number | null;
  creators: string[];
  synopsis: LocalizedText;
  imageUrl: string | null;
  popularity: number;
  provider: ProviderId;
  externalId: string;
  exact: boolean;
  similarity: number;
};

/**
 * The words of one form of the query for the full-text match: every word must be there and the
 * last one may be unfinished ("one pie" finds "One Piece"), which is what a person typing needs.
 * Only letters, their marks, digits and the joiners some scripts are written with survive, so the
 * text cannot add operators to the query. A word with no letter or digit is left out.
 */
export function tsQueryWords(form: string): string[] {
  return form
    .split(/\s+/u)
    .map((word) => word.replace(/[^\p{L}\p{M}\p{N}\p{Join_Control}]/gu, ""))
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
}

/**
 * One word as a `tsquery` of the 'simple' configuration, folded by the same function as
 * `search_vector`, so "łodz" and "straße" find what is held as "lodz" and "strasse" (SAG-288).
 * Folding can give an apostrophe ("ʼ" is a letter), which is syntax in `to_tsquery`: the folded
 * word goes in quotes with it escaped, so it stays text. A backslash is escaped too, though no
 * letter folds into one today (only signs do, and `tsQueryWords` drops them): a later rules file
 * of `unaccent` cannot break the query. A word folded into signs alone (a lone "ʼ") gives an empty
 * `tsquery`, which `&&` leaves out, as `tsQueryWords` leaves out a word of signs; Postgres logs a
 * notice for it. A word that folding splits ("½" is " 1/2") lets each piece be unfinished.
 */
function wordQuery(word: string, unfinished: boolean): SQL {
  const folded = sql`immutable_unaccent(${word}::text)`;
  const escaped = sql`replace(replace(${folded}, '\\', '\\\\'), '''', '''''')`;
  const end = unfinished ? sql`''':*'` : sql`''''`;
  return sql`to_tsquery('simple', '''' || ${escaped} || ${end})`;
}

/** Every word of one form, the last one unfinished. */
export function formQuery(words: string[]): SQL {
  const parts = words.map((word, index) =>
    wordQuery(word, index === words.length - 1),
  );
  return sql`(${sql.join(parts, sql` && `)})`;
}

/**
 * Looks for the query in the titles we already hold: a full-text match (the last word may be
 * unfinished), or titles that are close by trigram similarity (so "pokemn" finds "Pokémon").
 * The database folds the query and the titles with the same function, without capitals or Latin
 * accents, and looks for each form of `localQueryForms`. Exact titles first, then the closest,
 * then the most popular. Titles that people made themselves (`custom`) are private and never come
 * out of here. The title that comes back is the one in `locale`; what is matched is `title`,
 * `original_title` and the names in Spanish and English (SAG-49), so a title is found by its name in
 * the other language. `query` is the text as it was typed. `viewerId` is who searches (null for
 * a visitor): an adult title comes out only for a person who turned adult material on (SAG-70).
 * The answer is never kept in the shared cache, which holds only what the providers send.
 */
export async function searchLocal(
  db: SqlExecutor,
  query: string,
  type: MediaKind | undefined,
  locale: Locale,
  {
    limit = 20,
    viewerId = null,
  }: { limit?: number; viewerId?: string | null } = {},
): Promise<LocalHit[]> {
  const forms = localQueryForms(query);
  // One list of words per form, without repeats.
  const wordLists = [
    ...new Map(
      forms
        .map(tsQueryWords)
        .filter((list) => list.length > 0)
        .map((list) => [list.join(" "), list]),
    ).values(),
  ];
  if (wordLists.length === 0) return [];

  const words = sql.join(wordLists.map(formQuery), sql` || `);
  // Written out in each condition, not named once: only then can the planner use the indexes.
  const wanted = forms.map(
    (form) => sql`immutable_unaccent(lower(${form}::text))`,
  );
  const title = sql`immutable_unaccent(lower(m.title))`;
  const original = sql`immutable_unaccent(lower(coalesce(m.original_title, '')))`;
  const spanish = sql`immutable_unaccent(lower(coalesce(m.titles->>'es', '')))`;
  const english = sql`immutable_unaccent(lower(coalesce(m.titles->>'en', '')))`;
  const anyWanted = sql.join(wanted, sql`, `);
  const closeness = sql.join(
    wanted.flatMap((form) => [
      sql`similarity(${title}, ${form})`,
      sql`similarity(${original}, ${form})`,
      sql`similarity(${spanish}, ${form})`,
      sql`similarity(${english}, ${form})`,
    ]),
    sql`, `,
  );
  // These repeat the expressions of the trigram indexes: no `coalesce` here (SAG-187).
  const close = sql.join(
    wanted.flatMap((form) => [
      sql`immutable_unaccent(lower(m.title)) % ${form}`,
      sql`immutable_unaccent(lower(m.original_title)) % ${form}`,
      sql`immutable_unaccent(lower(m.titles->>'es')) % ${form}`,
      sql`immutable_unaccent(lower(m.titles->>'en')) % ${form}`,
    ]),
    sql` OR `,
  );

  const { rows } = await db.execute(sql`
    SELECT m.id, m.type::text AS type, ${localizedTitleSql("m", locale)} AS title,
           m.original_title, m.titles, m.year, m.creators, m.synopsis,
           m.image_url, m.popularity, e.provider::text AS provider, e.external_id,
           (${title} IN (${anyWanted}) OR ${original} IN (${anyWanted})
             OR ${spanish} IN (${anyWanted}) OR ${english} IN (${anyWanted})) AS exact,
           GREATEST(${closeness}) AS similarity
    FROM media_items m
    JOIN LATERAL (
      SELECT provider, external_id FROM media_external_ids
      WHERE media_id = m.id ORDER BY created_at LIMIT 1
    ) e ON true
    WHERE ${sharedTitleSql("m")}
      AND ${adultShownSql("m", viewerId)}
      AND (${type ?? null}::media_type IS NULL OR m.type = ${type ?? null}::media_type)
      AND (m.search_vector @@ (${words}) OR ${close})
    ORDER BY exact DESC, similarity DESC, m.popularity DESC
    LIMIT ${limit}
  `);

  return rows.map((row) => ({
    id: String(row.id),
    type: row.type as MediaKind,
    title: String(row.title),
    originalTitle: (row.original_title as string | null) ?? null,
    titles: (row.titles as LocalizedText | null) ?? {},
    year: (row.year as number | null) ?? null,
    creators: (row.creators as string[] | null) ?? [],
    synopsis: (row.synopsis as LocalizedText | null) ?? {},
    imageUrl: (row.image_url as string | null) ?? null,
    popularity: Number(row.popularity),
    provider: row.provider as ProviderId,
    externalId: String(row.external_id),
    exact: row.exact === true,
    similarity: Number(row.similarity),
  }));
}
