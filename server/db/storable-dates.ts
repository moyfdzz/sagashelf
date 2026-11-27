import { z } from "zod";

// The dates that come from outside (a file, a form, a provider) and are written to Postgres. One
// that it refuses makes its whole statement fail: an import writes a whole file in one (SAG-274),
// and a job or the parts of a series many rows in one (SAG-282).

/**
 * The first and last instants taken. The times are those of something done in the app (a review, a
 * favorite), which did not exist before the year 2000: an earlier one is a file edited by hand.
 * It also keeps out the years under 100, which come back from the database as text that `new Date`
 * reads as another year. Postgres does not read a year of six digits, as `toISOString` writes the
 * ones after 9999.
 */
const firstInstant = Date.parse("2000-01-01T00:00:00.000Z");
const lastInstant = Date.parse("9999-12-31T23:59:59.999Z");

const dayShape = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a `YYYY-MM-DD` text is a day that exists: JavaScript reads 30 February as 2 March. */
const onTheCalendar = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/**
 * A day as `YYYY-MM-DD` that is on the calendar. From the year 1, since Postgres has no year 0: a
 * person may have watched something long ago, and a day comes back as the same text.
 */
export const storableDay = z
  .string()
  .regex(dayShape)
  .refine((value) => !value.startsWith("0000") && onTheCalendar(value));

/**
 * A time with its offset, from the year 2000 to the year 9999 in UTC, answered in UTC. The text as
 * it came is never handed on: Postgres refuses an offset of 16 hours or more and a very long
 * fraction of a second, and both are valid ISO 8601 for Zod.
 */
export const storableInstant = z.iso
  .datetime({ offset: true })
  .refine((value) => {
    const instant = Date.parse(value);
    return instant >= firstInstant && instant <= lastInstant;
  })
  .transform((value) => new Date(value).toISOString());

// What a provider says (SAG-282). A value that does not fit is read as "not said", so the rest of
// the answer is kept. The days and the year are plain functions: a long series brings hundreds of
// episodes, and a Worker has little CPU.

/** The years of a title, the same ones the tables take (`media_items_year_check`). */
const firstTitleYear = 1000;
/** Only series have air dates, and there was no television before this. */
const firstAirYear = 1900;
const lastProviderYear = 2200;

const yearBetween = (year: number, first: number) =>
  year >= first && year <= lastProviderYear;

/** The year a title came out, or null. A book may be centuries old. */
export const titleYear = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  yearBetween(value, firstTitleYear)
    ? value
    : null;

/** The day something airs, as `YYYY-MM-DD`, or null. */
export function airDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = value.trim();
  return dayShape.test(day) &&
    yearBetween(Number(day.slice(0, 4)), firstAirYear) &&
    onTheCalendar(day)
    ? day
    : null;
}

const instantText = z.iso.datetime({ offset: true });

/** The exact moment something airs, in UTC, or null. */
export function airMoment(value: unknown): string | null {
  const text = instantText.safeParse(value);
  if (!text.success) return null;
  const moment = new Date(text.data);
  // An offset JavaScript cannot read gives no year, which is in no range.
  return yearBetween(moment.getUTCFullYear(), firstAirYear)
    ? moment.toISOString()
    : null;
}
