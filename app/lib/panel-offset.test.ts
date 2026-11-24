import { describe, expect, it } from "vitest";

import { panelOffset } from "./panel-offset";

describe("panelOffset", () => {
  const screen = { viewportWidth: 1000, panelWidth: 320 };

  it("does not move a panel that fits to the right of the icon", () => {
    expect(panelOffset({ ...screen, iconLeft: 100 })).toBe(0);
    expect(panelOffset({ ...screen, iconLeft: 664 })).toBe(0);
  });

  it("slides it left just enough when it would pass the right edge", () => {
    // The farthest left edge that fits is 1000 - 16 - 320 = 664.
    expect(panelOffset({ ...screen, iconLeft: 700 })).toBe(-36);
    expect(panelOffset({ ...screen, iconLeft: 980 })).toBe(-316);
  });

  it("slides it right when the icon is so close to the left edge that it would pass it", () => {
    expect(panelOffset({ ...screen, iconLeft: 4 })).toBe(12);
  });

  it("keeps a panel as wide as the screen allows between the margins on a phone", () => {
    const phone = { viewportWidth: 360, panelWidth: 328 };

    expect(panelOffset({ ...phone, iconLeft: 128 })).toBe(-112);
    expect(128 + panelOffset({ ...phone, iconLeft: 128 })).toBe(16);
    expect(panelOffset({ ...phone, iconLeft: 16 })).toBe(0);
  });

  it("always leaves the panel inside the margins", () => {
    for (const iconLeft of [0, 8, 40, 200, 480, 700, 940, 990]) {
      const left = iconLeft + panelOffset({ ...screen, iconLeft });
      expect(left).toBeGreaterThanOrEqual(16);
      expect(left + 320).toBeLessThanOrEqual(1000 - 16);
    }
  });

  it("uses another margin when it is asked to", () => {
    expect(panelOffset({ ...screen, iconLeft: 0, margin: 0 })).toBe(0);
    expect(panelOffset({ ...screen, iconLeft: 900, margin: 0 })).toBe(-220);
  });
});
