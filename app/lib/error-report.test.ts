import { describe, expect, it } from "vitest";

import { framesOf, reportKey, reportOf } from "./error-report";

const origin = "https://sagashelf.app";

const chromeStack = [
  "TypeError: Cannot read properties of undefined (reading 'ana@example.test')",
  "    at onClick (https://sagashelf.app/assets/root-AbC12.js:1:2345)",
  "    at https://sagashelf.app/assets/chunk-x_y.js?v=2:3:44",
  "    at Object.secret (chrome-extension://abcdef/content.js:10:5)",
  "    at https://other.site/assets/lib.js:1:1",
  "    at https://sagashelf.app/u/ana:5:1",
  "    at eval (eval at <anonymous> (https://sagashelf.app/assets/a.js:1:1), <anonymous>:1:1)",
].join("\n");

const firefoxStack = [
  "onClick@https://sagashelf.app/assets/root-AbC12.js:1:2345",
  "@https://sagashelf.app/assets/chunk-x_y.js#frag:3:44",
  "inject@moz-extension://abc/content.js:1:1",
].join("\n");

describe("framesOf", () => {
  it("reads the frames of our own scripts in a Chrome stack, newest first, without the query", () => {
    expect(framesOf(chromeStack, origin)).toEqual([
      { file: "/assets/root-AbC12.js", fn: "onClick", line: 1, col: 2345 },
      { file: "/assets/chunk-x_y.js", line: 3, col: 44 },
    ]);
  });

  it("reads the same in a Firefox stack", () => {
    expect(framesOf(firefoxStack, origin)).toEqual([
      { file: "/assets/root-AbC12.js", fn: "onClick", line: 1, col: 2345 },
      { file: "/assets/chunk-x_y.js", line: 3, col: 44 },
    ]);
  });

  it("never takes the message, even one that looks like a frame", () => {
    const stack =
      "Error: at https://sagashelf.app/assets/fake.js:1:1\n    at f (https://sagashelf.app/assets/real.js:2:3)";
    expect(framesOf(stack, origin)).toEqual([
      { file: "/assets/real.js", fn: "f", line: 2, col: 3 },
    ]);
  });

  it("keeps at most 20 frames", () => {
    const stack = Array.from(
      { length: 30 },
      (_, i) => `    at f${i} (https://sagashelf.app/assets/a.js:${i + 1}:1)`,
    ).join("\n");
    expect(framesOf(stack, origin)).toHaveLength(20);
  });

  it("leaves out a script of another site, even one whose origin is as long as ours", () => {
    const stack =
      "    at f (https://evilshelf.app/assets/x.js:1:1)\n    at g (https://sagashelf.app.evil.test/assets/y.js:1:1)";
    expect(framesOf(stack, origin)).toEqual([]);
  });

  it("gives nothing with no stack", () => {
    expect(framesOf(undefined, origin)).toEqual([]);
  });
});

describe("reportOf", () => {
  it("reports the name, the page and the frames, never the message", () => {
    const error = new TypeError("ana@example.test typed this");
    error.stack = chromeStack;
    const report = reportOf(error, "window", "/u/:username", origin);
    expect(report).toEqual({
      kind: "window",
      name: "TypeError",
      path: "/u/:username",
      frames: framesOf(chromeStack, origin),
    });
    expect(JSON.stringify(report)).not.toContain("ana@example.test");
  });

  it("reports nothing that is not ours: a value that is not an error, or no frame of our scripts", () => {
    expect(reportOf("boom", "rejection", "/", origin)).toBeNull();
    const foreign = new Error("x");
    foreign.stack =
      "Error: x\n    at f (chrome-extension://abc/content.js:1:1)";
    expect(reportOf(foreign, "window", "/", origin)).toBeNull();
  });

  it("reports nothing for an error of the server, which the router shows in its place and the Worker already sent", () => {
    const error = new Error("Unexpected Server Error");
    error.stack = chromeStack;
    expect(reportOf(error, "router", "/", origin)).toBeNull();
  });

  it("names an error whose name is not a class name 'Error'", () => {
    const error = new Error("x");
    error.name = "ana typed this";
    error.stack = chromeStack;
    expect(reportOf(error, "router", "/", origin)?.name).toBe("Error");
  });
});

describe("reportKey", () => {
  it("is the same for the same error in the same place, and not for another place", () => {
    const one = new Error("a");
    one.stack = chromeStack;
    const two = new Error("b");
    two.stack = chromeStack;
    const three = new Error("c");
    three.stack = firefoxStack.replace("1:2345", "9:9");
    const keyOf = (error: Error) => {
      const report = reportOf(error, "window", "/", origin);
      return report && reportKey(report);
    };
    expect(keyOf(one)).toBe(keyOf(two));
    expect(keyOf(one)).not.toBe(keyOf(three));
  });
});
