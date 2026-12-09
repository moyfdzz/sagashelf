import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/settings.avatar";
import { action, loader } from "./settings.avatar";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  claim: vi.fn(),
  apply: vi.fn(),
  moderate: vi.fn(),
  record: vi.fn(),
  moderationKeys: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  getUser: vi.fn(),
  applyStored: vi.fn(),
  clearStored: vi.fn(),
  findKey: vi.fn(),
  put: vi.fn(),
  deleteFile: vi.fn(),
  store: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: {
      updateUserProfileImage: mocks.update,
      deleteUserProfileImage: mocks.remove,
      getUser: mocks.getUser,
    },
  }),
}));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getClerkKeys: () => ({
    publishableKey: "pk_test_for_the_tests",
    secretKey: "sk_test_for_the_tests",
  }),
  getModerationKeys: mocks.moderationKeys,
  getPictureStore: mocks.store,
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
vi.mock("~server/db/avatar", () => ({
  claimAvatarUpload: mocks.claim,
  applyAvatar: mocks.apply,
  applyStoredPicture: mocks.applyStored,
  clearStoredPicture: mocks.clearStored,
  findPictureFiles: mocks.findKey,
}));
vi.mock("~server/db/picture-uploads", () => ({
  recordPictureUpload: mocks.record,
  sha256Hex: async () => "fake-hash",
}));
vi.mock("~server/moderation/sightengine", () => ({
  moderatePicture: mocks.moderate,
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };
const clerkTime = Date.UTC(2026, 10, 5, 12, 0, 0);
const newAddress = "https://img.clerk.com/new-picture";
const pictures = {
  bucket: { put: mocks.put, delete: mocks.deleteFile },
  origin: "https://img.sagashelf.app",
};
const oldKey = "p/00000000-0000-4000-8000-000000000001.jpg";
const moderationKeys = { apiUser: "fake-user", apiSecret: "fake-secret" };
// The start of the 512 px JPEG the page sends: its frame says the size (SAG-193).
// prettier-ignore
const jpegOf = (width: number, height: number) =>
  new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3,
    1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0,
  ]);
const jpeg = jpegOf(512, 512);

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.claim.mockReset().mockResolvedValue("ok");
  mocks.apply.mockReset().mockResolvedValue(true);
  mocks.moderate
    .mockReset()
    .mockResolvedValue({ verdict: "allowed", scores: { erotica: 0.01 } });
  mocks.record.mockReset().mockResolvedValue(undefined);
  mocks.moderationKeys.mockReset().mockReturnValue(moderationKeys);
  mocks.update.mockReset().mockResolvedValue({
    imageUrl: newAddress,
    hasImage: true,
    updatedAt: clerkTime,
  });
  mocks.remove.mockReset().mockResolvedValue({
    imageUrl: newAddress,
    hasImage: true,
    updatedAt: clerkTime,
  });
  mocks.getUser.mockReset().mockResolvedValue({
    imageUrl: newAddress,
    hasImage: true,
    updatedAt: clerkTime,
  });
  mocks.applyStored
    .mockReset()
    .mockResolvedValue({ applied: true, replacedKey: null });
  mocks.clearStored.mockReset().mockResolvedValue("delete");
  mocks.findKey
    .mockReset()
    .mockResolvedValue({ pictureKey: null, hiddenUrl: null });
  mocks.put.mockReset().mockResolvedValue(undefined);
  mocks.deleteFile.mockReset().mockResolvedValue(undefined);
  mocks.store.mockReset().mockReturnValue(pictures);
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

function formOf(fields: Record<string, string | File>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

function send(body: BodyInit, headers: Record<string, string> = {}) {
  const request = new Request("http://localhost/settings/avatar", {
    method: "POST",
    headers: { Origin: "http://localhost", ...headers },
    body,
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

// The browser's word for the type is a lie on purpose: only the bytes are asked.
const upload = (bytes: Uint8Array<ArrayBuffer> = jpeg, type = "image/png") =>
  send(
    formOf({
      intent: "upload",
      picture: new File([bytes], "name.png", { type }),
    }),
  );

type Answer = {
  data: { ok?: boolean; error?: string };
  init?: { status?: number };
};
const answer = (value: unknown) => value as Answer;

function expectNothingSaved() {
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.apply).not.toHaveBeenCalled();
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.applyStored).not.toHaveBeenCalled();
}

/** The name and the options the picture was saved with in R2. */
const savedFile = () =>
  mocks.put.mock.calls[0] as [
    string,
    Uint8Array,
    { httpMetadata: { contentType: string; cacheControl: string } },
  ];

describe("POST /settings/avatar, uploading", () => {
  it("checks the picture, saves it in R2 under a new name, then shows its address (SAG-329)", async () => {
    const result = answer(await upload());

    expect(result.data.ok).toBe(true);
    expect(mocks.claim).toHaveBeenCalledWith(db, "user-from-session");
    expect(mocks.moderate).toHaveBeenCalledWith(
      jpeg,
      "image/jpeg",
      moderationKeys,
    );
    const [key, bytes, options] = savedFile();
    expect(key).toMatch(/^p\/[0-9a-f-]{36}\.jpg$/);
    expect(bytes).toEqual(jpeg);
    // What the cache of Cloudflare needs to keep it, and so to scan it.
    expect(options.httpMetadata).toEqual({
      contentType: "image/jpeg",
      cacheControl: "public, max-age=86400",
    });
    expect(mocks.applyStored).toHaveBeenCalledWith(
      db,
      "user-from-session",
      key,
      `https://img.sagashelf.app/${key}`,
    );
    // Clerk keeps its own picture: nothing is uploaded there any more.
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.deleteFile).not.toHaveBeenCalled();
  });

  it("gives every picture a new name", async () => {
    await upload();
    await upload();

    const [first, second] = mocks.put.mock.calls.map(([key]) => key as string);
    expect(first).not.toBe(second);
  });

  it("deletes the file it replaced, once the new one is shown", async () => {
    mocks.applyStored.mockResolvedValue({ applied: true, replacedKey: oldKey });

    await upload();

    expect(mocks.deleteFile).toHaveBeenCalledWith(oldKey);
    expect(mocks.applyStored.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteFile.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("deletes the new file when the account was erased meanwhile", async () => {
    mocks.applyStored.mockResolvedValue({ applied: false, replacedKey: null });

    await expect(upload()).rejects.toMatchObject({ init: { status: 403 } });
    expect(mocks.deleteFile).toHaveBeenCalledWith(savedFile()[0]);
  });

  it("deletes the new file and tells the person when our write fails", async () => {
    mocks.applyStored.mockRejectedValue(new Error("database"));

    const result = answer(await upload());

    expect(result.data.error).toBe("failed");
    expect(result.init?.status).toBe(502);
    expect(mocks.deleteFile).toHaveBeenCalledWith(savedFile()[0]);
  });

  it("tells the person when R2 refuses, and writes nothing here", async () => {
    mocks.put.mockRejectedValue(new Error("r2"));

    const result = answer(await upload());

    expect(result.data.error).toBe("failed");
    expect(result.init?.status).toBe(502);
    expect(mocks.applyStored).not.toHaveBeenCalled();
  });

  it("saves nothing and spends nothing when this deployment has no bucket", async () => {
    mocks.store.mockReturnValue(null);

    const result = answer(await upload());

    expect(result.data.error).toBe("unavailable");
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it.each([
    [
      "a PNG of 512 px",
      // The signature, the IHDR with the size (its CRC is not read), then IDAT.
      // prettier-ignore
      () => new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 2, 0, 8, 6, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 2, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0, 0, 0, 0,
      ]),
    ],
    [
      "a still WebP of 640 by 480",
      // The first bytes of a lossy WebP written by libwebp.
      // prettier-ignore
      () => new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x70, 2, 0, 0, 0x57, 0x45, 0x42, 0x50,
        0x56, 0x50, 0x38, 0x20, 0x64, 2, 0, 0, 0xf0, 0x43, 0, 0x9d, 0x01, 0x2a,
        0x80, 0x02, 0xe0, 0x01, 0x3e, 0x6d,
      ]),
    ],
  ])("refuses %s: only a JPEG is stored (ADR-084)", async (_name, make) => {
    const result = answer(await upload(make()));

    expect(result.data.error).toBe("invalid_type");
    expect(mocks.claim).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it("asks in order: the limit of the day, then the moderation, then R2, then the database", async () => {
    await upload();

    const order = [
      mocks.claim,
      mocks.moderate,
      mocks.put,
      mocks.applyStored,
    ].map((mock) => mock.mock.invocationCallOrder[0] ?? 0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it.each([
    ["allowed", { erotica: 0.01 }],
    ["rejected", { erotica: 0.9 }],
    ["unavailable", null],
  ])(
    "leaves a record of a try that is %s (SAG-142)",
    async (verdict, scores) => {
      mocks.moderate.mockResolvedValue({ verdict, scores });

      const request = new Request("http://localhost/settings/avatar", {
        method: "POST",
        headers: {
          Origin: "http://localhost",
          "CF-Connecting-IP": "203.0.113.7",
        },
        body: formOf({
          intent: "upload",
          picture: new File([jpeg], "name.png"),
        }),
      });
      await action({ request, context: {} } as unknown as Route.ActionArgs);

      expect(mocks.record).toHaveBeenCalledWith(db, {
        userId: "user-from-session",
        sha256: "fake-hash",
        result: verdict,
        scores,
        ipAddress: "203.0.113.7",
      });
    },
  );

  it("publishes nothing when the record cannot be written", async () => {
    mocks.record.mockRejectedValue(new Error("database"));

    const result = answer(await upload());

    expect(result.data.error).toBe("failed");
    expect(result.init?.status).toBe(502);
    expectNothingSaved();
  });

  it("leaves no record for a file refused before the moderation", async () => {
    await upload(new TextEncoder().encode("not a picture"));
    mocks.claim.mockResolvedValue("limit");
    await upload();

    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("saves nothing when the moderation refuses the picture", async () => {
    mocks.moderate.mockResolvedValue({ verdict: "rejected", scores: null });

    const result = answer(await upload());

    expect(result.data.error).toBe("rejected");
    expect(result.init?.status).toBe(422);
    expectNothingSaved();
  });

  it("saves nothing when the moderation cannot answer", async () => {
    mocks.moderate.mockResolvedValue({ verdict: "unavailable", scores: null });

    const result = answer(await upload());

    expect(result.data.error).toBe("unavailable");
    expect(result.init?.status).toBe(503);
    expectNothingSaved();
  });

  it("saves nothing and spends nothing when this deployment has no moderation", async () => {
    mocks.moderationKeys.mockReturnValue(null);

    const result = answer(await upload());

    expect(result.data.error).toBe("unavailable");
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it("asks nothing of the moderation after the limit of the day", async () => {
    mocks.claim.mockResolvedValue("limit");

    const result = answer(await upload());

    expect(result.data.error).toBe("limit");
    expect(result.init?.status).toBe(429);
    expect(mocks.moderate).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it("refuses an erased account", async () => {
    mocks.claim.mockResolvedValue("gone");

    await expect(upload()).rejects.toMatchObject({ init: { status: 403 } });
    expect(mocks.moderate).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it.each([
    ["an SVG", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ["a program", "MZ-this-is-not-a-picture"],
    ["a page", "<!doctype html><script>"],
  ])(
    "refuses %s called a PNG, before anything is spent",
    async (_name, text) => {
      const result = answer(await upload(new TextEncoder().encode(text)));

      expect(result.data.error).toBe("invalid_type");
      expect(result.init?.status).toBe(400);
      expect(mocks.claim).not.toHaveBeenCalled();
      expect(mocks.moderate).not.toHaveBeenCalled();
      expectNothingSaved();
    },
  );

  it.each([
    ["a picture that says it is huge", () => jpegOf(30_000, 30_000)],
    ["a picture whose header is cut before its size", () => jpeg.slice(0, 8)],
    [
      "an animated WebP",
      () =>
        // prettier-ignore
        new Uint8Array([
          0x52, 0x49, 0x46, 0x46, 0x70, 2, 0, 0, 0x57, 0x45, 0x42, 0x50,
          0x56, 0x50, 0x38, 0x58, 0x0a, 0, 0, 0, 0x02, 0, 0, 0, 0x27, 0, 0, 0x1d, 0, 0,
        ]),
    ],
  ])(
    "refuses %s like a wrong type, before anything is spent (SAG-193)",
    async (_name, make) => {
      const result = answer(await upload(make()));

      expect(result.data.error).toBe("invalid_type");
      expect(result.init?.status).toBe(400);
      expect(mocks.claim).not.toHaveBeenCalled();
      expect(mocks.moderate).not.toHaveBeenCalled();
      expectNothingSaved();
    },
  );

  it("refuses a file over the limit, by the header and by what arrives", async () => {
    const big = new Uint8Array(1024 * 1024 + 1).fill(0xff);

    const byHeader = answer(
      await send("x", { "Content-Length": String(2 * 1024 * 1024) }),
    );
    expect(byHeader.data.error).toBe("too_large");
    expect(byHeader.init?.status).toBe(413);

    const byField = answer(await upload(big));
    expect(byField.data.error).toBe("too_large");
    expectNothingSaved();
  });
});

describe("POST /settings/avatar, removing", () => {
  it("removes it in Clerk and writes what Clerk answers, with no moderation", async () => {
    const result = answer(await send(formOf({ intent: "remove" })));

    expect(result.data.ok).toBe(true);
    expect(mocks.remove).toHaveBeenCalledWith("clerk_1");
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
    expect(mocks.apply).toHaveBeenCalledWith(
      db,
      "user-from-session",
      newAddress,
      true,
      new Date(clerkTime),
    );
  });

  it("writes that the image is now one Clerk generated, as Clerk says (SAG-144)", async () => {
    mocks.remove.mockResolvedValue({
      imageUrl: newAddress,
      hasImage: false,
      updatedAt: clerkTime,
    });

    await send(formOf({ intent: "remove" }));

    expect(mocks.apply).toHaveBeenCalledWith(
      db,
      "user-from-session",
      newAddress,
      false,
      new Date(clerkTime),
    );
  });

  it("tells the person when Clerk refuses", async () => {
    mocks.remove.mockRejectedValue(new Error("no"));

    const result = answer(await send(formOf({ intent: "remove" })));

    expect(result.data.error).toBe("failed");
    expect(mocks.apply).not.toHaveBeenCalled();
  });
});

describe("POST /settings/avatar, removing a picture of R2 (SAG-329)", () => {
  beforeEach(() => {
    mocks.findKey.mockResolvedValue({ pictureKey: oldKey, hiddenUrl: null });
  });

  it("goes back to the picture of Clerk, leaves it there, and deletes the file after", async () => {
    const result = answer(await send(formOf({ intent: "remove" })));

    expect(result.data.ok).toBe(true);
    expect(mocks.findKey).toHaveBeenCalledWith(db, "clerk_1");
    expect(mocks.getUser).toHaveBeenCalledWith("clerk_1");
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.clearStored).toHaveBeenCalledWith(
      db,
      "user-from-session",
      oldKey,
      {
        avatarUrl: newAddress,
        hasOwnPicture: true,
        updatedAt: new Date(clerkTime),
      },
    );
    expect(mocks.deleteFile).toHaveBeenCalledWith(oldKey);
    expect(mocks.clearStored.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteFile.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each([
    ["it was no longer the one shown", null],
    ["a report hid it, and it waits for the answer", "keep"],
  ])("keeps the file when %s", async (_why, cleared) => {
    mocks.clearStored.mockResolvedValue(cleared);

    expect(answer(await send(formOf({ intent: "remove" }))).data.ok).toBe(true);
    expect(mocks.deleteFile).not.toHaveBeenCalled();
  });

  it("changes nothing when Clerk cannot say which picture it has", async () => {
    mocks.getUser.mockRejectedValue(new Error("no"));

    const result = answer(await send(formOf({ intent: "remove" })));

    expect(result.data.error).toBe("failed");
    expect(mocks.clearStored).not.toHaveBeenCalled();
    expect(mocks.deleteFile).not.toHaveBeenCalled();
  });

  it("changes nothing without the bucket, which could not delete the file", async () => {
    mocks.store.mockReturnValue(null);

    const result = answer(await send(formOf({ intent: "remove" })));

    expect(result.data.error).toBe("failed");
    expect(mocks.clearStored).not.toHaveBeenCalled();
  });
});

describe("POST /settings/avatar, who may ask", () => {
  it("refuses a page of another site before anything else", async () => {
    const result = answer(
      await send(formOf({ intent: "remove" }), {
        Origin: "https://evil.example",
      }),
    );

    expect(result.init?.status).toBe(403);
    expect(mocks.requireUser).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("uses the limit of writes of the person", async () => {
    await upload();

    expect(mocks.limit.mock.calls[0]?.[0].key).toContain(
      "avatar:user-from-session",
    );
  });

  it("saves nothing and spends nothing past that limit", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    await upload().catch(() => undefined);

    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it("refuses a field the form does not have, and a form with no picture", async () => {
    const extra = answer(
      await send(formOf({ intent: "remove", clerkId: "someone_else" })),
    );
    expect(extra.data.error).toBe("invalid_request");

    const empty = answer(await send(formOf({ intent: "upload" })));
    expect(empty.data.error).toBe("invalid_request");
    expectNothingSaved();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("answers a GET with a 405", () => {
    expect(() => loader()).toThrow();
  });
});
