import { describe, expect, it } from "vitest";

import { nextTheme, readTheme, themeCookie } from "./theme";

describe("readTheme", () => {
  it("reads the mode that was chosen", () => {
    expect(readTheme("theme=dark")).toBe("dark");
    expect(readTheme("theme=light")).toBe("light");
  });

  it("finds it among other cookies", () => {
    expect(readTheme("locale=es; theme=dark; other=1")).toBe("dark");
    expect(readTheme("  theme=light ;locale=en")).toBe("light");
  });

  it("is null when nothing was chosen, so the system can decide", () => {
    expect(readTheme(null)).toBeNull();
    expect(readTheme("")).toBeNull();
    expect(readTheme("locale=es")).toBeNull();
  });

  it("is null for a value that is not a mode, and never trusts it", () => {
    for (const header of [
      "theme=",
      "theme=system",
      "theme=DARK",
      "theme=<script>",
      "theme=dark=light",
    ]) {
      expect(readTheme(header), header).toBeNull();
    }
  });

  it("reads a valid theme even when another cookie next to it is malformed", () => {
    expect(readTheme("theme=dark; evil")).toBe("dark");
  });

  it("does not take another cookie whose name ends the same way", () => {
    expect(readTheme("mytheme=dark")).toBeNull();
  });
});

describe("nextTheme (SAG-226)", () => {
  it("goes from the system to the mode the system does not show, so the first press changes the page", () => {
    expect(nextTheme(null, false)).toBe("dark");
    expect(nextTheme(null, true)).toBe("light");
  });

  it("then keeps the system's own mode, even if the system changes later", () => {
    expect(nextTheme("dark", false)).toBe("light");
    expect(nextTheme("light", true)).toBe("dark");
  });

  it("then follows the system again", () => {
    expect(nextTheme("light", false)).toBeNull();
    expect(nextTheme("dark", true)).toBeNull();
  });

  it("comes back to the system after three presses, whatever the system shows", () => {
    for (const systemDark of [false, true]) {
      let choice = nextTheme(null, systemDark);
      choice = nextTheme(choice, systemDark);
      expect(choice).not.toBeNull();
      expect(nextTheme(choice, systemDark)).toBeNull();
    }
  });
});

describe("themeCookie", () => {
  it("lasts a year, for the whole site, and is not sent from other sites", () => {
    const cookie = themeCookie("dark", false);

    expect(cookie).toContain("theme=dark");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("is Secure on https only", () => {
    expect(themeCookie("light", true)).toContain("; Secure");
    expect(themeCookie("light", false)).not.toContain("Secure");
  });

  it("can be read back by readTheme", () => {
    expect(readTheme(themeCookie("dark", true))).toBe("dark");
  });

  it("expires at once, empty, when the system is followed again (SAG-226)", () => {
    const cookie = themeCookie(null, true);

    expect(cookie).toContain("theme=;");
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/");
    expect(readTheme(cookie)).toBeNull();
  });
});
