import type { SqlExecutor } from "../db/clerk-sync";
import {
  getSagaBySlug,
  listSagas,
  type SagaListItem,
  type SagaPage,
} from "../db/sagas";
import type { Locale } from "../providers/types";
import { edgeKey, withEdgeCopy } from "../trending/edge-copy";

/**
 * What the page of a saga and the list of sagas read from the database for a visitor, kept at the
 * edge for an hour so a second visit opens no database (SAG-355, ADR-091). Only the data is kept,
 * and never for a request with a session. A saga an administrator publishes, edits or takes back
 * shows to a visitor within the hour.
 */
const sagaCopySeconds = 60 * 60;

type OpenDb = () => Promise<SqlExecutor>;

/** The saga as a visitor sees it, or null when there is none to show (never kept). */
export function readVisitorSaga(
  cache: Cache | null,
  openDb: OpenDb,
  slug: string,
): Promise<SagaPage | null> {
  return withEdgeCopy<SagaPage | null>({
    cache,
    key: edgeKey("saga", "v1", { slug }),
    seconds: (saga) => (saga ? sagaCopySeconds : 0),
    parse: (body) => {
      const copy = body as Partial<SagaPage> | null;
      return copy?.slug === slug && Array.isArray(copy.members)
        ? (copy as SagaPage)
        : null;
    },
    load: async () => getSagaBySlug(await openDb(), slug, null),
  });
}

/** The list of sagas for a text and a language. The text is part of the key as it was typed. */
export function listVisitorSagas(
  cache: Cache | null,
  openDb: OpenDb,
  query: { search: string; locale: Locale },
): Promise<SagaListItem[]> {
  return withEdgeCopy<SagaListItem[]>({
    cache,
    key: edgeKey("sagas", "v1", { q: query.search, locale: query.locale }),
    seconds: sagaCopySeconds,
    parse: (body) => (Array.isArray(body) ? (body as SagaListItem[]) : null),
    load: async () => listSagas(await openDb(), query),
  });
}
