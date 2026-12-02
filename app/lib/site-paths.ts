import type { Locale } from "~/locales/languages";

/**
 * The public pages have one address per language (SAG-311, ADR-075): English at the bare address,
 * Spanish under `/es`. The words of a path are the same in both; only a title's slug changes. Every
 * other page (search, the session pages, the profiles, the administration) has one address, and its
 * language comes from the person: the cookie, then the browser.
 *
 * `server/locale-path.ts` builds the same prefix for the addresses the server writes (a title, the
 * trending list, a saga); `app/lib/site-paths.test.ts` checks that both agree.
 */
export const spanishPrefix = "/es";

/** The path of every public page, without the prefix of a language. */
const publicPage =
  /^\/(?:|privacy|terms|community|credits|trending|sagas|sagas\/[^/]+|media\/[^/]+\/[^/]+)$/;

/** Whether a path (no prefix, no query) is a public page, one with an address per language. */
export function isPublicPage(path: string): boolean {
  return publicPage.test(path);
}

/**
 * The path a request is for, as a page: a client navigation asks for `<path>.data` (and the home
 * for `/_root.data`), and a trailing slash names the same page.
 */
function pagePath(pathname: string): string {
  let path = pathname;
  if (path === "/_root.data") return "/";
  if (path.endsWith(".data")) path = path.slice(0, -".data".length);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path || "/";
}

/** The path without the Spanish prefix, and whether it had one. */
function splitPrefix(path: string): { spanish: boolean; rest: string } {
  if (path === spanishPrefix) return { spanish: true, rest: "/" };
  if (path.startsWith(`${spanishPrefix}/`)) {
    return { spanish: true, rest: path.slice(spanishPrefix.length) };
  }
  return { spanish: false, rest: path };
}

/**
 * The language an address decides, or null when the person decides it. An address under `/es` is
 * Spanish even when it names no page, so its 404 is in Spanish too.
 */
export function localeOfPath(pathname: string): Locale | null {
  const { spanish, rest } = splitPrefix(pagePath(pathname));
  if (spanish) return "es";
  return isPublicPage(rest) ? "en" : null;
}

/**
 * The address of a path of the site in a language: a public page gets the prefix of Spanish, any
 * other path is left as it is. A query or a fragment stays after the path.
 */
export function localizePath(path: string, locale: Locale): string {
  const end = path.search(/[?#]/);
  const bare = end === -1 ? path : path.slice(0, end);
  const tail = end === -1 ? "" : path.slice(end);
  const { spanish, rest } = splitPrefix(bare);
  // An address under `/es` that is no public page (a 404) is Spanish; English is the same path
  // without the prefix, so the language switch can leave it.
  if (!isPublicPage(rest)) {
    return spanish && locale === "en" ? `${rest}${tail}` : path;
  }
  if (locale === "en") return `${rest}${tail}`;
  return `${rest === "/" ? spanishPrefix : `${spanishPrefix}${rest}`}${tail}`;
}

/**
 * The first of our languages that an `Accept-Language` header asks for, by its weights, or null.
 * `es-MX` and `es-419` are Spanish; a language we do not have is skipped.
 */
export function acceptedLocale(header: string | null): Locale | null {
  if (!header) return null;
  const asked = header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params
        .map((param) => /^\s*q=([0-9.]+)\s*$/.exec(param)?.[1])
        .find((value) => value !== undefined);
      return {
        tag: tag.trim().toLowerCase(),
        weight: q ? Number(q) : 1,
        index,
      };
    })
    .filter((one) => one.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const { tag } of asked) {
    const primary = tag.split("-")[0];
    if (primary === "es" || primary === "en") return primary;
  }
  return null;
}
