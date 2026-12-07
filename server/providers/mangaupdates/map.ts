/**
 * MangaUpdates through its public API (SAG-327, ADR-080). A series answers `GET /v1/series/<id>`,
 * and its number of volumes is only in the text of `status`, written by its editors (read
 * 2026-12-07):
 *
 * - `116 Volumes (Ongoing)`
 * - `24 Volumes (Complete)`, then a blank line and one line per part (`Part 1: 11 Volumes`)
 * - `200 Chapters + Prologue (Complete)`, then `15 Volumes (Complete)` on the next line
 * - `183 Chapters (Complete)` for a webtoon, which has no volumes
 *
 * Its field `completed` is not about the volumes (a series of two volumes that are out said
 * `false`), so whether they are all out is read from the same line.
 */

import { volumeCountOrNull } from "../volume-count";

export type MangaupdatesSeries = {
  /** The number of volumes, or null when the text gives none. */
  volumeCount: number | null;
  /** The volumes are all out: the first parenthesis of the line of the count says `(Complete)`. */
  final: boolean;
};

/** A line that starts with the number of volumes: `43 Volumes (Ongoing)`, `1 Volume`. */
const volumeLine = /^(\d{1,4})\s+volumes?\b(.*)$/i;
/**
 * The first parenthesis of the line says whether the volumes are all out: a later one can be about
 * something else (`12 Volumes (Ongoing) + 1 Side Story (Complete)`).
 */
const complete = /^[^(]*\(\s*complete\s*\)/i;

/** No status of a series is this long; a longer text is cut before it is read. */
const maxStatusLength = 2000;

/**
 * The number of volumes in the first block of a status (before its first blank line), which is the
 * whole series; the blocks after it count each part. The first line that starts with a count wins.
 */
export function volumesOfStatus(status: unknown): MangaupdatesSeries {
  if (typeof status !== "string") return { volumeCount: null, final: false };
  const [firstBlock = ""] = status
    .slice(0, maxStatusLength)
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/);
  for (const line of firstBlock.split("\n")) {
    const match = volumeLine.exec(line.trim());
    if (!match) continue;
    const volumeCount = volumeCountOrNull(Number(match[1]));
    return {
      volumeCount,
      final: volumeCount !== null && complete.test(match[2] ?? ""),
    };
  }
  return { volumeCount: null, final: false };
}

/** The answer for a series, or null when it is not one (no object, or no `series_id`). */
export function parseSeries(answer: unknown): MangaupdatesSeries | null {
  if (typeof answer !== "object" || answer === null) return null;
  const record = answer as { series_id?: unknown; status?: unknown };
  if (typeof record.series_id !== "number") return null;
  return volumesOfStatus(record.status);
}
