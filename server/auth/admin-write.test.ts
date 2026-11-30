import { beforeEach, describe, expect, it, vi } from "vitest";

import { readAdminWrite } from "./admin-write";
import {
  maxModerationFormBytes,
  maxNoteLength,
  moderationActionSchema,
} from "../moderation/panel-schema";
import {
  createSagaSchema,
  maxAdminFormBytes,
  maxSagaName,
  sagaActionSchema,
} from "../sagas/admin-schema";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("./require", () => ({ requireRole: mocks.requireRole }));
vi.mock("../runtime-env", () => ({
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));

beforeEach(() => {
  mocks.requireRole
    .mockReset()
    .mockResolvedValue({ id: "admin-1", clerkId: "c", role: "admin" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

const send = (
  body: string,
  headers: Record<string, string> = {},
  origin = "https://sagashelf.app",
  maxBytes = 64,
) =>
  readAdminWrite(
    {
      request: new Request("https://sagashelf.app/admin/sagas", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: origin,
          ...headers,
        },
        body,
      }),
      params: {},
      context: {},
    } as never,
    "sagas",
    maxBytes,
  );

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return thrown as { init?: { status: number }; status?: number };
  }
  throw new Error("Expected a refusal");
}

describe("readAdminWrite", () => {
  it("gives the administrator of the session and the fields of the form", async () => {
    const result = await send("intent=publish");

    expect(result.user.id).toBe("admin-1");
    expect(result.form).toEqual({ intent: "publish" });
    expect(mocks.requireRole).toHaveBeenCalledWith(expect.anything(), "admin");
  });

  it("limits the writes of each administrator, by name and by person", async () => {
    await send("intent=publish");

    expect(mocks.limit).toHaveBeenCalledWith({
      key: "admin:sagas:admin-1:unknown",
    });
  });

  it("refuses a form from another site before it asks who the person is", async () => {
    const thrown = await refusal(
      send("intent=publish", {}, "https://evil.example"),
    );

    expect(thrown.init?.status).toBe(403);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it("accepts a form that carries no Origin, as a browser sends it for some requests", async () => {
    const request = new Request("https://sagashelf.app/admin/sagas", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "intent=publish",
    });

    const result = await readAdminWrite(
      { request, params: {}, context: {} } as never,
      "sagas",
      64,
    );

    expect(result.form).toEqual({ intent: "publish" });
  });

  it("refuses a body that says it is too big, and one that is too big and says nothing", async () => {
    const declared = await refusal(
      send("intent=publish", { "Content-Length": "5000" }),
    );
    const real = await refusal(
      send(`intent=rename&titleEn=${"a".repeat(200)}`),
    );

    expect(declared.init?.status).toBe(413);
    expect(real.init?.status).toBe(413);
    expect(mocks.requireRole).not.toHaveBeenCalledTimes(0);
  });

  it("lets the refusal of the guard through: a visitor and a person who is not an administrator write nothing", async () => {
    const forbidden = { init: { status: 403 } };
    mocks.requireRole.mockRejectedValue(forbidden);

    const thrown = await refusal(send("intent=publish"));

    expect(thrown).toBe(forbidden);
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it("answers 429 when the person is over the limit, and reads nothing", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    const thrown = (await refusal(
      send("intent=publish"),
    )) as unknown as Response;

    expect(thrown.status).toBe(429);
  });
});

// The longest form each page can send, every free field in emoji: four bytes of UTF-8, twelve once
// URL-encoded (SAG-290).
describe("the byte limits of the administration forms", () => {
  const emoji = (count: number) => "🎬".repeat(count);
  // With its size in the header, as a browser sends it, so both checks of the size run.
  const longest = (form: Record<string, string>, maxBytes: number) => {
    const body = new URLSearchParams(form).toString();
    const size = String(new TextEncoder().encode(body).length);
    return send(body, { "Content-Length": size }, undefined, maxBytes);
  };

  it("takes a moderation note of the longest length in emoji, with the costliest username and reason", async () => {
    // The username and the reason are counted in UTF-16 units, so their costliest character is
    // one unit of three bytes ("あ", nine once encoded), not an emoji of two units.
    const form = {
      intent: "warn_person",
      username: "あ".repeat(30),
      reason: "あ".repeat(40),
      note: emoji(maxNoteLength),
    };

    const result = await longest(form, maxModerationFormBytes);

    expect(result.form).toEqual(form);
    expect(moderationActionSchema.safeParse(result.form).success).toBe(true);
  });

  it("takes both names of a saga at the longest length in emoji, to create or to rename", async () => {
    const names = { titleEs: emoji(maxSagaName), titleEn: emoji(maxSagaName) };

    const created = await longest(
      { intent: "create", ...names },
      maxAdminFormBytes,
    );
    const renamed = await longest(
      { intent: "rename", ...names },
      maxAdminFormBytes,
    );

    expect(createSagaSchema.safeParse(created.form).success).toBe(true);
    expect(sagaActionSchema.safeParse(renamed.form).success).toBe(true);
  });
});
