import { describe, expect, it } from "vitest";

import {
  canonicalTimeZone,
  fallbackTimeZone,
  isTimeZone,
  timeZoneNames,
  todayIn,
  zoneOrFallback,
} from "./time-zone";

describe("todayIn", () => {
  it("saves the same day for an action at 8 pm in Mexico City (02:00 UTC the next day)", () => {
    const eightPm = new Date("2026-11-26T02:00:00Z");
    expect(todayIn("America/Mexico_City", eightPm)).toBe("2026-11-25");
    // What the code did before SAG-214.
    expect(eightPm.toISOString().slice(0, 10)).toBe("2026-11-26");
  });

  it("follows the zone on both sides of midnight UTC", () => {
    const before = new Date("2026-11-25T23:59:59Z");
    const after = new Date("2026-11-26T00:00:00Z");
    expect(todayIn("America/Mexico_City", before)).toBe("2026-11-25");
    expect(todayIn("America/Mexico_City", after)).toBe("2026-11-25");
    expect(todayIn("UTC", before)).toBe("2026-11-25");
    expect(todayIn("UTC", after)).toBe("2026-11-26");
    // A zone ahead of UTC is already on the next day before midnight UTC.
    expect(todayIn("Asia/Tokyo", before)).toBe("2026-11-26");
  });

  it("uses Mexico City when there is no zone or it is not one", () => {
    const eightPm = new Date("2026-11-26T02:00:00Z");
    expect(fallbackTimeZone).toBe("America/Mexico_City");
    for (const zone of [null, undefined, "", "Mars/Olympus", "UTC; drop"]) {
      expect(todayIn(zone, eightPm)).toBe("2026-11-25");
    }
  });
});

describe("zoneOrFallback (SAG-281)", () => {
  it("keeps a zone the runtime knows", () => {
    expect(zoneOrFallback("Europe/Madrid")).toBe("Europe/Madrid");
    expect(zoneOrFallback("UTC")).toBe("UTC");
  });

  it("answers the fallback for no zone or one the runtime does not know", () => {
    for (const zone of [null, undefined, "", "Mars/Olympus", "UTC; drop"]) {
      expect(zoneOrFallback(zone)).toBe("America/Mexico_City");
    }
  });
});

describe("canonicalTimeZone", () => {
  it("spells a zone the way the runtime does", () => {
    expect(canonicalTimeZone("utc")).toBe("UTC");
    expect(canonicalTimeZone("america/mexico_city")).toBe(
      "America/Mexico_City",
    );
    expect(canonicalTimeZone("Europe/Madrid")).toBe("Europe/Madrid");
  });
});

describe("isTimeZone", () => {
  it("accepts zone names, old names included", () => {
    for (const zone of [
      "America/Mexico_City",
      "UTC",
      "Etc/GMT+6",
      "Asia/Calcutta",
    ]) {
      expect(isTimeZone(zone)).toBe(true);
    }
  });

  it("refuses anything else", () => {
    for (const zone of [
      "",
      "Mars/Olympus",
      "../etc",
      "+05:30",
      "-06:00",
      "America/Mexico City",
      "A".repeat(65),
    ]) {
      expect(isTimeZone(zone)).toBe(false);
    }
  });

  it("offers only names it accepts", () => {
    const names = timeZoneNames();
    expect(names).toContain("America/Mexico_City");
    expect(names.every(isTimeZone)).toBe(true);
  });
});
