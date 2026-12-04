import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Vitest hands a CSS import back empty, so the file is read as text.
const css = readFileSync(new URL("./app.css", import.meta.url), "utf8");

describe("the stylesheet", () => {
  it("keeps the page from scrolling while a modal dialog is open", () => {
    expect(css).toMatch(
      /html:has\(dialog\[open\]:modal\)\s*\{[^}]*overflow:\s*hidden/,
    );
  });

  // SAG-63 left this open: "if the content jumps sideways when the dialog opens on desktop, decide
  // then". It did (7 px with a 15 px scrollbar, measured in SAG-125), so the room is reserved for
  // the whole app, and a modal that hides the scrollbar no longer moves what is centered.
  it("reserves the space of the scrollbar, so a modal that hides it moves nothing", () => {
    expect(css).toMatch(/html\s*\{[^}]*scrollbar-gutter:\s*stable/);
  });
});

describe("heights of the screen (SAG-226)", () => {
  // `vh` is the tallest the screen can be: on a phone with the browser's bar shown, a box of 100vh
  // is taller than what is seen, and a dialog's buttons fall under the bar. `dvh` is what is seen.
  it("measures a box against the visible screen, never in vh or with h-screen (100vh)", () => {
    const files = readdirSync(new URL(".", import.meta.url), {
      recursive: true,
      encoding: "utf8",
    }).filter(
      (name) => /\.(tsx|ts|css)$/.test(name) && !/\.test\.tsx?$/.test(name),
    );
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((name) =>
      /\b\d+vh\b|\b(?:min-|max-)?h-screen\b/.test(
        readFileSync(
          new URL(name.replaceAll("\\", "/"), import.meta.url),
          "utf8",
        ),
      ),
    );

    expect(offenders).toEqual([]);
  });
});
