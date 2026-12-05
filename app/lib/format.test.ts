import { describe, expect, it } from "vitest";

import {
  fallbackTimeZone,
  formatDate,
  formatList,
  formatMoment,
  formatNumber,
  formatRelativeTime,
} from "./format";

const date = new Date("2026-10-20T23:30:00Z");

describe("formatDate", () => {
  it("uses the active language", () => {
    expect(formatDate(date, "es")).toBe("20 de octubre de 2026");
    expect(formatDate(date, "en")).toBe("October 20, 2026");
  });

  it("writes a calendar day as that day, whatever the zone of anybody", () => {
    // How a viewing or an air date arrives: midnight UTC of that day. In Mexico City that moment
    // is still the 4th, and the page must say the 5th.
    const day = Date.parse("2026-11-05T00:00:00Z");

    expect(formatDate(day, "en", { dateStyle: "short" })).toBe("11/5/26");
    // A zone slipped into the options changes nothing.
    expect(
      formatDate(day, "en", {
        dateStyle: "short",
        timeZone: "America/Mexico_City",
      }),
    ).toBe("11/5/26");
  });
});

describe("formatMoment (SAG-281)", () => {
  const at = new Date("2026-11-07T03:00:00Z");
  const time = { timeStyle: "short" } as const;

  it("writes a date and a time in the zone it is given, in both languages", () => {
    // 9 pm on the 6th in Mexico City, which the app used to show as 3:00 on the 7th.
    expect(formatMoment(at, "es", "America/Mexico_City")).toBe(
      "6 nov 2026, 21:00",
    );
    expect(formatMoment(at, "en", "America/Mexico_City")).toMatch(
      /^Nov 6, 2026, 9:00\sPM$/,
    );
    expect(formatMoment(at, "es", "Asia/Tokyo")).toBe("7 nov 2026, 12:00");
    expect(formatMoment(at, "es", "UTC", time)).toBe("3:00");
  });

  it("changes the day with the zone when only the date is asked for", () => {
    const date = { dateStyle: "medium" } as const;

    expect(formatMoment(at, "es", "America/Mexico_City", date)).toBe(
      "6 nov 2026",
    );
    expect(formatMoment(at, "es", "Europe/Madrid", date)).toBe("7 nov 2026");
  });

  it("follows the daylight saving time of a zone that has it", () => {
    const madrid = (iso: string) =>
      formatMoment(new Date(iso), "es", "Europe/Madrid", time);

    expect(madrid("2026-07-01T12:00:00Z")).toBe("14:00");
    expect(madrid("2026-12-01T12:00:00Z")).toBe("13:00");
  });

  it("uses the fallback zone, not an error, for a zone this runtime does not know", () => {
    expect(formatMoment(at, "es", "Mars/Olympus")).toBe("6 nov 2026, 21:00");
    expect(fallbackTimeZone).toBe("America/Mexico_City");
  });
});

describe("formatNumber", () => {
  it("uses the separators of each language", () => {
    expect(formatNumber(1234567.5, "es-MX")).toBe("1,234,567.5");
    expect(formatNumber(1234567.5, "en")).toBe("1,234,567.5");
    expect(formatNumber(1234567.5, "es")).toBe("1.234.567,5");
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2026-10-20T12:00:00Z");

  it("picks the unit that fits", () => {
    expect(
      formatRelativeTime(new Date("2026-10-17T12:00:00Z"), "en", now),
    ).toBe("3 days ago");
    expect(
      formatRelativeTime(new Date("2026-10-17T12:00:00Z"), "es", now),
    ).toBe("hace 3 días");
    expect(
      formatRelativeTime(new Date("2026-10-20T14:00:00Z"), "en", now),
    ).toBe("in 2 hours");
  });

  it("uses natural words for the nearest day", () => {
    expect(
      formatRelativeTime(new Date("2026-10-19T12:00:00Z"), "en", now),
    ).toBe("yesterday");
    expect(
      formatRelativeTime(new Date("2026-10-19T12:00:00Z"), "es", now),
    ).toBe("ayer");
  });

  it("writes a moment a little ahead of the clock as now", () => {
    expect(
      formatRelativeTime(new Date("2026-10-20T12:00:01Z"), "es", now),
    ).toBe("ahora");
    expect(
      formatRelativeTime(new Date("2026-10-20T12:00:59Z"), "en", now),
    ).toBe("now");
    expect(
      formatRelativeTime(new Date("2026-10-20T12:01:00Z"), "es", now),
    ).toBe("ahora");
  });

  it("keeps a real future moment in the future", () => {
    expect(
      formatRelativeTime(new Date("2026-10-20T12:01:01Z"), "en", now),
    ).toBe("in 1 minute");
    expect(
      formatRelativeTime(new Date("2026-10-20T12:01:01Z"), "es", now),
    ).toBe("dentro de 1 minuto");
  });

  it("writes a moment just past as now", () => {
    expect(
      formatRelativeTime(new Date("2026-10-20T11:59:59.6Z"), "es", now),
    ).toBe("ahora");
  });
});

describe("formatList", () => {
  it("writes a list the way the language does", () => {
    expect(formatList(["Acción", "Drama", "Misterio"], "es")).toBe(
      "Acción, Drama y Misterio",
    );
    expect(formatList(["Action", "Drama", "Mystery"], "en")).toBe(
      "Action, Drama, and Mystery",
    );
  });

  it("says two with a word, one alone, and an empty list as nothing", () => {
    expect(formatList(["Acción", "Drama"], "es")).toBe("Acción y Drama");
    expect(formatList(["Action", "Drama"], "en")).toBe("Action and Drama");
    expect(formatList(["Acción"], "es")).toBe("Acción");
    expect(formatList([], "es")).toBe("");
  });
});
