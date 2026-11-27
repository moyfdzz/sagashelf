import { describe, expect, it } from "vitest";

import { safeRedirectPath } from "./redirect-path";

describe("safeRedirectPath", () => {
  it.each([
    "/",
    "/lists?page=2",
    "/media/open?provider=tmdb&id=movie%2F603",
    "/search?q=dragon%20ball#results",
    "/search?q=dragon+ball",
    "/u/someone/lists",
  ])("keeps a path on this site (%s)", (value) => {
    expect(safeRedirectPath(value)).toBe(value);
  });

  it.each([
    null,
    undefined,
    "",
    "https://evil.example",
    "https://evil.example/path",
    "//evil.example",
    "//evil.example/path",
    "/\\evil.example",
    "/\\evil.example/path",
    "\\evil.example",
    "evil",
    "javascript:alert(1)",
  ])("falls back to home for %s", (value) => {
    expect(safeRedirectPath(value)).toBe("/");
  });

  // A browser removes tabs and new lines from an address, so these would read as "//evil.example".
  it.each([
    ["a tab", "/\t/evil.example/path"],
    ["a new line", "/\n/evil.example/path"],
    ["a carriage return", "/\r/evil.example/path"],
    ["a tab before the path", "\t/lists"],
    ["a NUL", "/lists\0"],
    ["a space", "/lists?q=dragon ball"],
    ["a new line at the end", "/lists\n"],
  ])("falls back to home for %s", (_name, value) => {
    expect(safeRedirectPath(value)).toBe("/");
  });

  it.each(["/.//evil.example/path", "/x/..//evil.example/path"])(
    "falls back to home when the path without its dots would name another site (%s)",
    (value) => {
      expect(safeRedirectPath(value)).toBe("/");
    },
  );

  it("writes letters outside ASCII the way a Location header takes them", () => {
    const path = safeRedirectPath("/buscar?q=進撃");

    expect(path).toBe("/buscar?q=%E9%80%B2%E6%92%83");
    expect(() => new Headers({ Location: path })).not.toThrow();
  });

  it("gives a value that a Location header accepts", () => {
    const values = [
      "/\n/evil.example",
      "/lists\0",
      "/lists\r\nSet-Cookie: a=b",
      "/a" + String.fromCharCode(0x200b) + "/evil.example",
      "/a" + String.fromCharCode(0xd800),
    ];
    for (const value of values) {
      expect(
        () => new Headers({ Location: safeRedirectPath(value) }),
      ).not.toThrow();
    }
  });
});
