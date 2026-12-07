/**
 * The most volumes a series is believed to have. The longest manga have about 200 (KochiKame 201,
 * Golgo 13 past 200), so a bigger number is a mistake of the source, not a count (SAG-327).
 */
export const maxVolumeCount = 1000;

/**
 * A number of volumes from a source, or null when it is not a whole number from 1 to
 * `maxVolumeCount`. MangaUpdates and Wikidata both go through it, so the table takes what they say.
 */
export function volumeCountOrNull(value: unknown): number | null {
  const count = typeof value === "string" ? Number(value.trim()) : value;
  return typeof count === "number" &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= maxVolumeCount
    ? count
    : null;
}
