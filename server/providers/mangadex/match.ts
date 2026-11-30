import { sameName } from "../match-name";
import { parseExternalId, type MangadexManga } from "./map";

/**
 * The one manga of a search that a tracker means by its name and year (SAG-297), or null. The name
 * must be the title or one of the alternative titles MangaDex lists, in any language (so "Attack on
 * Titan" and "Ataque a los titanes" find "Shingeki no Kyojin"), accents and capitals aside, and the
 * year must be its first year. Two that fit are a guess, and the row is listed instead.
 */
export function pickManga(
  list: readonly MangadexManga[],
  wanted: { title: string; year: number },
): string | null {
  const fits = list.filter((manga) => {
    const attributes = manga.attributes;
    if (!attributes || attributes.year !== wanted.year) return false;
    const names = [
      ...Object.values(attributes.title ?? {}),
      ...(attributes.altTitles ?? []).flatMap((alt) => Object.values(alt)),
    ];
    return names.some((name) => sameName(wanted.title, name));
  });
  const [only, other] = fits;
  return only && !other ? parseExternalId(only.id) : null;
}
