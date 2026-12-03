import { inLanguage } from "../locale-path";
import type { Locale, MediaKind } from "../providers/types";

export const mediaKinds = [
  "anime",
  "movie",
  "series",
  "book",
  "manga",
] as const satisfies readonly MediaKind[];

export function isMediaKind(value: string): value is MediaKind {
  return (mediaKinds as readonly string[]).includes(value);
}

const uuidTail =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * Latin letters that are not a letter plus an accent, so NFKD leaves them whole and the
 * filter below would drop them ("Łódź" became "odz"). Each maps as Postgres `unaccent`
 * folds it for search (SAG-288; read from the local database), so `ĸ` is "q".
 * Keys are lowercase, and the map runs after NFKD so `ǿ` (`ø` plus an accent) is caught too;
 * lowercasing must stay after NFKD, which turns `™` into "TM".
 */
const plainLetters: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  ŀ: "l",
  ƚ: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ħ: "h",
  ı: "i",
  ɨ: "i",
  ĸ: "q",
  ŋ: "n",
  ŧ: "t",
  ƀ: "b",
  ǥ: "g",
  ȼ: "c",
  ƶ: "z",
};
const plainLetter = new RegExp(`[${Object.keys(plainLetters).join("")}]`, "g");

/** The longest readable part of an address, in characters. */
export const maxSlugLength = 60;

/** The readable part of an address: lowercase letters and digits, no accents, joined by hyphens. */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(plainLetter, (letter) => plainLetters[letter] ?? letter)
    // Latin letters and digits only, so the address needs no escaping.
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxSlugLength)
    .replace(/-+$/g, "");
  return slug || "title";
}

/**
 * The address of a title in a language: `/media/movie/matrix-<id>` in English,
 * `/es/media/movie/matrix-<id>` in Spanish (SAG-311). The title is the one of that language, so the
 * slug follows it.
 */
export function mediaPath(
  type: MediaKind,
  title: string,
  id: string,
  locale: Locale,
): string {
  return inLanguage(`/media/${type}/${slugify(title)}-${id}`, locale);
}

/** The id at the end of the last part of the address, or null. The words before it are for people. */
export function idFromSlug(slugAndId: string): string | null {
  return uuidTail.exec(slugAndId.toLowerCase())?.[1] ?? null;
}

/** The address that opens a title we do not hold yet: it saves it, then goes to the canonical one. */
export function openPath(provider: string, externalId: string): string {
  return `/media/open?${new URLSearchParams({ provider, id: externalId })}`;
}
