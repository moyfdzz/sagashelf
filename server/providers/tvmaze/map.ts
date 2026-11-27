/**
 * TVmaze (CC BY-SA, credited on the credits page and next to the date) through its REST API
 * (SAG-90, ADR-027). A show answers `GET /shows/<id>?embed=nextepisode` with its `status` and, when
 * it has one, the next episode embedded (read 2026-10-30 and 2026-10-31).
 */

import { airDay, airMoment } from "../../db/storable-dates";
import {
  cleanLine,
  firstCharacters,
  providerLineOrNull,
} from "../../http/form-text";

/** The next episode of a show, as it is kept. */
export type TvmazeNextEpisode = {
  /** `YYYY-MM-DD`, in the time of the network that shows it. */
  airDate: string;
  /** The exact moment, when TVmaze says it. */
  airStamp: string | null;
  season: number | null;
  number: number | null;
  name: string | null;
};

export type TvmazeShow = {
  /** `Running`, `Ended`, `To Be Determined` or `In Development`, as TVmaze writes it. */
  status: string | null;
  next: TvmazeNextEpisode | null;
};

// What a cut can leave loose. A cut may take the mark that closes an embedding or an isolate of
// direction, and then the order of what the page writes after the name changes.
const directionRanges = /[\u{202A}-\u{202C}\u{2066}-\u{2069}]/gu;
// A cut inside an emoji of several parts leaves the joiner that led to the next one.
const joinersAtEnd = /[\u200C\u200D]+$/u;

// The answers of a run are written by one statement, so a text is cut by whole characters and
// loses what Postgres refuses (SAG-282).
const statusOrNull = (value: unknown): string | null =>
  typeof value === "string"
    ? cleanLine(firstCharacters(value.trim(), 40)) || null
    : null;

// The name of an episode keeps what its script is written with, like the name of a title
// (SAG-287). Only a name that was cut loses its direction ranges and the joiners at its end: some
// words end in one.
const nameOrNull = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const whole = value.trim();
  const cut = firstCharacters(whole, 200);
  return providerLineOrNull(
    cut === whole
      ? cut
      : cut.replace(directionRanges, "").replace(joinersAtEnd, ""),
  );
};

const countOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? Math.min(value, 9999)
    : null;

/** A show as TVmaze sends it, reduced to what is read. Anything that does not look right is left out. */
export function parseShow(raw: unknown): TvmazeShow {
  const show = (raw ?? {}) as {
    status?: unknown;
    _embedded?: { nextepisode?: Record<string, unknown> | null };
  };
  const status = statusOrNull(show.status);
  const episode = show._embedded?.nextepisode;
  const airDate = airDay(episode?.airdate);
  if (!episode || !airDate) {
    return { status, next: null };
  }
  return {
    status,
    next: {
      airDate,
      airStamp: airMoment(episode.airstamp),
      season: countOrNull(episode.season),
      number: countOrNull(episode.number),
      name: nameOrNull(episode.name),
    },
  };
}

const day = 24 * 60 * 60 * 1000;

/**
 * When a show is asked about again (SAG-90): the day after its next episode comes out, but not
 * later than a week and not sooner than six hours (so an episode whose date has passed is not
 * asked about on every run); a show that is running with no date, in a week; and one that is over,
 * or that TVmaze no longer knows (`null`), in three months.
 */
export function nextCheckAt(now: Date, show: TvmazeShow | null): Date {
  if (show?.next) {
    const after = new Date(`${show.next.airDate}T12:00:00Z`).getTime() + day;
    const soonest = now.getTime() + 6 * 60 * 60 * 1000;
    const latest = now.getTime() + 7 * day;
    return new Date(Math.min(Math.max(after, soonest), latest));
  }
  const running =
    show?.status === "Running" ||
    show?.status === "To Be Determined" ||
    show?.status === "In Development";
  return new Date(now.getTime() + (running ? 7 : 90) * day);
}
