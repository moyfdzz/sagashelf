import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  asMessageError,
  asMessageId,
  asMessageNotice,
  messageActionSchema,
  pageOfForm,
  runMessageAction,
} from "./messages-panel";

const mocks = vi.hoisted(() => ({
  deleteContactMessage: vi.fn(),
  setContactMessageStatus: vi.fn(),
}));

vi.mock("../db/contact-messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db/contact-messages")>()),
  deleteContactMessage: mocks.deleteContactMessage,
  setContactMessageStatus: mocks.setContactMessageStatus,
}));

const db = { fake: "database" } as never;
const actor = "admin-1";
const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

beforeEach(() => {
  mocks.deleteContactMessage.mockReset().mockResolvedValue(true);
  mocks.setContactMessageStatus.mockReset().mockResolvedValue(true);
});

describe("messageActionSchema (SAG-110)", () => {
  it("takes one of three actions and the id of a message, and no other field", () => {
    for (const intent of ["handled", "reopen", "delete"]) {
      expect(messageActionSchema.safeParse({ intent, id }).success).toBe(true);
    }
    expect(messageActionSchema.safeParse({ intent: "ban", id }).success).toBe(
      false,
    );
    expect(
      messageActionSchema.safeParse({ intent: "delete", id: "nope" }).success,
    ).toBe(false);
    expect(
      messageActionSchema.safeParse({ intent: "delete", id, extra: "x" })
        .success,
    ).toBe(false);
  });

  it("takes the page the form was on, a whole number from 1 to the last page (SAG-201)", () => {
    expect(
      messageActionSchema.parse({ intent: "delete", id, page: "3" }),
    ).toEqual({ intent: "delete", id, page: 3 });
    expect(messageActionSchema.parse({ intent: "delete", id })).toEqual({
      intent: "delete",
      id,
    });
    for (const page of ["0", "", "-1", "2.5", "1001", "x"]) {
      expect(
        messageActionSchema.safeParse({ intent: "delete", id, page }).success,
      ).toBe(false);
    }
    expect(
      messageActionSchema.safeParse({ intent: "delete", id, page: "1000" })
        .success,
    ).toBe(true);
  });

  it("reads the page of a form, also a refused one, and the first when it cannot (SAG-201)", () => {
    expect(pageOfForm("7")).toBe(7);
    expect(pageOfForm(undefined)).toBe(1);
    for (const value of ["0", "x", "2.5", "1001", ""]) {
      expect(pageOfForm(value)).toBe(1);
    }
  });

  it("reads the address with words it knows only", () => {
    expect(asMessageNotice("deleted")).toBe("deleted");
    expect(asMessageNotice("<b>")).toBeNull();
    expect(asMessageNotice(null)).toBeNull();
    expect(asMessageError("not_found")).toBe("not_found");
    expect(asMessageError("moved")).toBe("moved");
    expect(asMessageError("failed")).toBeNull();
    expect(asMessageId(id)).toBe(id);
    expect(asMessageId("x")).toBeNull();
    expect(asMessageId(null)).toBeNull();
  });
});

describe("runMessageAction", () => {
  it("marks as handled or as new again, as the administrator of the session", async () => {
    expect(await runMessageAction(db, actor, { intent: "handled", id })).toBe(
      "notice=handled",
    );
    expect(mocks.setContactMessageStatus).toHaveBeenLastCalledWith(
      db,
      actor,
      id,
      "handled",
    );

    expect(await runMessageAction(db, actor, { intent: "reopen", id })).toBe(
      "notice=reopened",
    );
    expect(mocks.setContactMessageStatus).toHaveBeenLastCalledWith(
      db,
      actor,
      id,
      "new",
    );
  });

  it("deletes", async () => {
    expect(await runMessageAction(db, actor, { intent: "delete", id })).toBe(
      "notice=deleted",
    );
    expect(mocks.deleteContactMessage).toHaveBeenCalledWith(db, actor, id);
  });

  it("says not found when nothing changed", async () => {
    mocks.setContactMessageStatus.mockResolvedValue(false);
    mocks.deleteContactMessage.mockResolvedValue(false);

    for (const intent of ["handled", "reopen", "delete"] as const) {
      expect(await runMessageAction(db, actor, { intent, id })).toBe(
        "error=not_found",
      );
    }
  });
});
