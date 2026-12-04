import { describe, expect, it } from "vitest";

import { messagesPath } from "./messages-path";

describe("messagesPath (SAG-201)", () => {
  it("leaves the page out on the first page, so the address of before still names it", () => {
    expect(messagesPath(1)).toBe("/admin/messages");
    expect(messagesPath(1, "notice=deleted")).toBe(
      "/admin/messages?notice=deleted",
    );
  });

  it("puts the page before what the page says", () => {
    expect(messagesPath(2)).toBe("/admin/messages?page=2");
    expect(messagesPath(3, "error=not_found")).toBe(
      "/admin/messages?page=3&error=not_found",
    );
  });
});
