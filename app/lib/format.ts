import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";

// Server and browser must print the same text while hydrating, so no date is written in the
// zone of the machine that draws it (ADR-068). There are two kinds of dates:
// - a calendar day (a viewing, an air date), which reads the same everywhere: `formatDate`;
// - a moment (when something happened), read in the zone of the person: `formatMoment`.

/** A calendar day is stored and passed around as midnight UTC, so it is written in UTC. */
const calendarDayZone = "UTC";

/**
 * The zone for a visitor and for a person who has not chosen one. The same as the one of
 * `server/account/time-zone.ts`, which this code cannot import (a test keeps both equal).
 */
export const fallbackTimeZone = "America/Mexico_City";

/**
 * The zone of the person who is looking, as the server decided it. `app/root.tsx` provides it, so
 * the browser uses the value the server drew the page with.
 */
export const ViewerTimeZone = createContext(fallbackTimeZone);

/** A calendar day. Never for a moment: in most zones its day is not the day of UTC. */
export function formatDate(
  value: Date | number,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "long" },
): string {
  return new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: calendarDayZone,
  }).format(value);
}

/**
 * A moment in `timeZone`. An older browser may not know a zone the server does: it gets the
 * fallback instead of an error that would take the whole page down.
 */
export function formatMoment(
  value: Date | number,
  locale: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
): string {
  const formatter = (zone: string) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
  try {
    return formatter(timeZone).format(value);
  } catch {
    return formatter(fallbackTimeZone).format(value);
  }
}

export function formatNumber(
  value: number,
  locale: string,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

/** "Action, Drama and Mystery" / "Acción, Drama y Misterio": a list written the way the language writes it. */
export function formatList(values: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(values);
}

const relativeUnits: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 60 * 60 * 24 * 365],
  ["month", 60 * 60 * 24 * 30],
  ["week", 60 * 60 * 24 * 7],
  ["day", 60 * 60 * 24],
  ["hour", 60 * 60],
  ["minute", 60],
  ["second", 1],
];

/**
 * How far ahead of `now` a moment may be and still read as "now" (SAG-323).
 * A row stamped by the database can be ahead of the clock that draws it (the
 * Worker's on the server, the person's on hydration), and "in 1 second" reads
 * wrong. A minute covers ordinary clock drift; the callers only show past
 * moments, while a real future time is still written as one.
 */
const clockSkewSeconds = 60;

/** "3 days ago" / "hace 3 días", choosing the unit that fits. `now` is injectable for tests. */
export function formatRelativeTime(
  value: Date | number,
  locale: string,
  now: Date | number = Date.now(),
): string {
  const rawSeconds = (Number(value) - Number(now)) / 1000;
  const diffSeconds =
    rawSeconds > 0 && rawSeconds <= clockSkewSeconds ? 0 : rawSeconds;
  const [unit, secondsInUnit] = relativeUnits.find(
    ([, seconds]) => Math.abs(diffSeconds) >= seconds,
  ) ?? ["second", 1];

  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(diffSeconds / secondsInUnit),
    unit,
  );
}

/** The same helpers, bound to the language the page is showing. */
export function useFormatters() {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const timeZone = useContext(ViewerTimeZone);

  return {
    formatDate: (value: Date | number, options?: Intl.DateTimeFormatOptions) =>
      formatDate(value, locale, options),
    formatMoment: (
      value: Date | number,
      options?: Intl.DateTimeFormatOptions,
    ) => formatMoment(value, locale, timeZone, options),
    formatNumber: (value: number, options?: Intl.NumberFormatOptions) =>
      formatNumber(value, locale, options),
    formatRelativeTime: (value: Date | number) =>
      formatRelativeTime(value, locale),
    formatList: (values: readonly string[]) => formatList(values, locale),
  };
}
