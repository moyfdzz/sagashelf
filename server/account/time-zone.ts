/**
 * The time zone of a person (SAG-214, ADR-067). It decides which day "today" is when a date is
 * saved for them (the start or the end of a title); dates are still shown in UTC (ADR-008) until
 * SAG-281. A person who has not chosen one gets the zone of Mexico City, where the app is made for.
 */
export const fallbackTimeZone = "America/Mexico_City";

// The same shape the `users_time_zone_check` constraint asks for: an IANA name such as
// "America/Mexico_City", "Etc/GMT+6" or "UTC".
export const timeZoneMaxLength = 64;
const timeZoneShape = /^[A-Za-z][A-Za-z0-9_+/-]*$/;

/** Whether `value` is a zone name this runtime knows. A link (an old name) counts too. */
export function isTimeZone(value: string): boolean {
  if (value.length > timeZoneMaxLength || !timeZoneShape.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The name the runtime uses for `value` ("utc" is "UTC", "america/mexico_city" is
 * "America/Mexico_City"), so one zone is never stored under two spellings. Call it on a value
 * `isTimeZone` accepted.
 */
export function canonicalTimeZone(value: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions()
    .timeZone;
}

/** The zone names to offer in the settings, as the runtime of the server knows them. */
export function timeZoneNames(): string[] {
  return Intl.supportedValuesOf("timeZone");
}

/**
 * The day it is at `now` in `zone`, as `YYYY-MM-DD`. A null or unknown zone uses the fallback, so a
 * bad value in a row can never stop a save.
 */
export function todayIn(zone: string | null | undefined, now = new Date()) {
  const timeZone = zone && isTimeZone(zone) ? zone : fallbackTimeZone;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
