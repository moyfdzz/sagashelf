import { describe, expect, it } from "vitest";

import {
  airDay,
  airMoment,
  storableDay,
  storableInstant,
  titleYear,
} from "./storable-dates";

describe("a day Postgres can store (SAG-274)", () => {
  it.each(["0001-01-01", "1969-07-20", "2024-02-29", "9999-12-31"])(
    "takes %s",
    (value) => {
      expect(storableDay.parse(value)).toBe(value);
    },
  );

  it.each([
    // Postgres has no year 0.
    "0000-01-01",
    "0000-12-31",
    "2026-02-30",
    "2026-13-01",
    "02/01/2026",
    "+010000-01-01",
    "",
  ])("refuses %j", (value) => {
    expect(storableDay.safeParse(value).success).toBe(false);
  });
});

describe("a time Postgres can store (SAG-274)", () => {
  it.each([
    ["2026-11-20T18:30:00Z", "2026-11-20T18:30:00.000Z"],
    ["2026-11-20T12:30:00-06:00", "2026-11-20T18:30:00.000Z"],
    // The first and the last instant taken.
    ["2000-01-01T00:00:00Z", "2000-01-01T00:00:00.000Z"],
    ["9999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z"],
    // Postgres refuses these two as they are written; in UTC it takes them.
    ["2020-01-01T00:00:00+23:00", "2019-12-31T01:00:00.000Z"],
    [`2020-01-01T00:00:00.${"1".repeat(200)}Z`, "2020-01-01T00:00:00.111Z"],
  ])("answers %s in UTC", (value, expected) => {
    expect(storableInstant.parse(value)).toBe(expected);
  });

  it.each([
    "0000-06-01T00:00:00Z",
    // Postgres takes these, and it would be read back as 2001.
    "0001-01-01T00:00:00Z",
    "1999-12-31T23:59:59.999Z",
    // The year 2000 in its own zone, the year 1999 in UTC.
    "2000-01-01T00:00:00+05:00",
    // The year 9999 in its own zone, the year 10000 in UTC.
    "9999-12-31T23:59:59-05:00",
    "2026-11-20T18:30:00",
    "2026-11-20",
    "2026-02-30T00:00:00Z",
    "yesterday",
  ])("refuses %j", (value) => {
    expect(storableInstant.safeParse(value).success).toBe(false);
  });
});

describe("the year of a title a provider says (SAG-282)", () => {
  it.each([1000, 1488, 1874, 2026, 2200])("takes %i", (year) => {
    expect(titleYear(year)).toBe(year);
  });

  it.each([0, 1, 960, 999, 2201, 99999, -500, 1999.5, NaN, "1999", null])(
    "reads %j as no year",
    (year) => {
      expect(titleYear(year)).toBeNull();
    },
  );
});

describe("the day something airs (SAG-282)", () => {
  it.each(["1900-01-01", "1969-07-20", "2024-02-29", "2200-12-31"])(
    "takes %s",
    (day) => {
      expect(airDay(day)).toBe(day);
    },
  );

  it("takes a day with spaces around it", () => {
    expect(airDay(" 2026-11-01 ")).toBe("2026-11-01");
  });

  it.each([
    "0000-01-01",
    "0000-00-00",
    "1899-12-31",
    "2201-01-01",
    // JavaScript reads it as 2 March.
    "2026-02-30",
    "2026-13-45",
    "2026-11-1",
    "2026-11-011",
    "soon",
    "",
    20261101,
    null,
    undefined,
  ])("reads %j as no day", (day) => {
    expect(airDay(day)).toBeNull();
  });
});

describe("the moment something airs (SAG-282)", () => {
  it.each([
    ["2026-11-02T01:00:00+00:00", "2026-11-02T01:00:00.000Z"],
    ["2026-11-01T19:00:00-06:00", "2026-11-02T01:00:00.000Z"],
    ["1900-01-01T00:00:00Z", "1900-01-01T00:00:00.000Z"],
    ["2200-12-31T23:59:59Z", "2200-12-31T23:59:59.000Z"],
  ])("answers %s in UTC", (moment, expected) => {
    expect(airMoment(moment)).toBe(expected);
  });

  it.each([
    "0000-01-01T00:00:00Z",
    "1899-12-31T23:59:59Z",
    // The year 1900 in its own zone, the year 1899 in UTC.
    "1900-01-01T00:00:00+05:00",
    // The year 2200 in its own zone, the year 2201 in UTC.
    "2200-12-31T23:00:00-05:00",
    "2026-02-30T01:00:00Z",
    "2026-13-01T01:00:00Z",
    "+275000-01-01T00:00:00Z",
    "2026-11-02T01:00:00+99:00",
    "2026-11-02",
    // JavaScript reads these two as days of 2001.
    "March 5",
    "1",
    "not a moment",
    "",
    null,
    undefined,
  ])("reads %j as no moment", (moment) => {
    expect(airMoment(moment)).toBeNull();
  });
});
