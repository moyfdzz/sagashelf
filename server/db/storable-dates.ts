import { z } from "zod";

// The dates that come from outside (a file, a form) and are written to Postgres. One that it
// refuses makes its whole statement fail, and an import writes a whole file in one (SAG-274).

/**
 * The first and last instants taken. The times are those of something done in the app (a review, a
 * favorite), which did not exist before the year 2000: an earlier one is a file edited by hand.
 * It also keeps out the years under 100, which come back from the database as text that `new Date`
 * reads as another year. Postgres does not read a year of six digits, as `toISOString` writes the
 * ones after 9999.
 */
const firstInstant = Date.parse("2000-01-01T00:00:00.000Z");
const lastInstant = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * A day as `YYYY-MM-DD` that is on the calendar. From the year 1, since Postgres has no year 0: a
 * person may have watched something long ago, and a day comes back as the same text.
 */
export const storableDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !value.startsWith("0000") &&
      !Number.isNaN(date.getTime()) &&
      date.toISOString().startsWith(value)
    );
  });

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
