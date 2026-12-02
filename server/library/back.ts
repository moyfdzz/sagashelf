import { z } from "zod";

import { libraryPath } from "./path";
import { libraryQuerySchema } from "./schema";

/**
 * The address of the library as the person left it, read from the `Referer` of the entry page, or
 * null when they did not come from the library. Only the library of this site counts (same
 * origin, and the path is exactly `/library`). The tab, the search, the filters, the sort, the
 * view and the page of each section are read with the schema of the library page itself and the
 * address is built again with `libraryPath`, so whatever the `Referer` held, the result can only be
 * `/library` and the parameters the page knows.
 */
export function libraryBackPath(
  referer: string | null,
  origin: string,
): string | null {
  if (!referer) return null;

  let from: URL;
  try {
    from = new URL(referer);
  } catch {
    return null;
  }
  if (from.origin !== origin || from.pathname !== "/library") return null;

  const query = libraryQuerySchema.parse(Object.fromEntries(from.searchParams));
  return libraryPath(query, query.pages, { keepPages: true });
}

const entryId = z.uuid();

/**
 * The address of the entry a person came from, read from the `Referer` of a title page, or null
 * when they did not come from an entry. Only `/library/<id>` of this site counts, with an id that
 * is a UUID; the address is built again from the id, in lowercase, and nothing else is kept.
 */
export function entryBackPath(
  referer: string | null,
  origin: string,
): string | null {
  if (!referer) return null;

  let from: URL;
  try {
    from = new URL(referer);
  } catch {
    return null;
  }
  if (from.origin !== origin) return null;

  const match = /^\/library\/([^/]+)$/.exec(from.pathname);
  return entryPath(match?.[1]);
}

/** The address of the entry of `id`, in lowercase, or null when `id` is not a UUID. */
export function entryPath(id: unknown): `/library/${string}` | null {
  const parsed = entryId.safeParse(id);
  return parsed.success ? `/library/${parsed.data.toLowerCase()}` : null;
}

/**
 * The entry page of a title, or the library when the address does not hold an id. A real page, to
 * be the fallback way back of a form of the entry that only takes a POST (SAG-294).
 */
export function entryPage(id: string | undefined): `/${string}` {
  return entryPath(id) ?? "/library";
}

// A title page, as `mediaPath` writes it: `/media/<kind>/<words>-<id>`, in lowercase.
const titlePage =
  /^\/media\/(?:anime|movie|series|book|manga)\/[a-z0-9-]{1,140}$/;

/**
 * Where a person goes after a form of the library that they sent without JavaScript, so they
 * come back to the page they were on: the library as they left it, or the title page. It is read
 * from the `Referer` and only the pages of this site that these forms live on are accepted; the
 * library is built again with `libraryBackPath`, and a title page is only its path. Anything else
 * goes to `fallback`, so a `Referer` never takes a person anywhere else.
 */
export function returnPath(
  referer: string | null,
  origin: string,
  fallback: string,
): string {
  const library = libraryBackPath(referer, origin);
  if (library) return library;
  if (!referer) return fallback;

  try {
    const from = new URL(referer);
    if (from.origin === origin && titlePage.test(from.pathname)) {
      return from.pathname;
    }
  } catch {
    // Not an address: the fallback.
  }
  return fallback;
}
