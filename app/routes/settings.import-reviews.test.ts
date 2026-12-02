import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/settings.import-reviews";
import { action, headers, loader } from "./settings.import-reviews";
import { maxReviewImportBytes } from "~server/reviews/import-limits";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  next: vi.fn(),
  preview: vi.fn(),
  run: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getWriteLimiter: () => ({ limit: mocks.limit }),
  getClerkKeys: () => ({
    publishableKey: "publishable-key-for-tests",
    secretKey: "secret-for-tests",
  }),
}));
vi.mock("~server/db/review-import", () => ({
  nextReviewImportAt: mocks.next,
}));
vi.mock("~server/reviews/import", () => ({
  previewReviewImport: mocks.preview,
  runReviewImport: mocks.run,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const preview = {
  add: 1,
  skipped: [],
  shared: { public: 1, friends: 0 },
  nextAt: null,
};

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user-from-session" });
  mocks.next.mockReset().mockResolvedValue(null);
  mocks.preview.mockReset().mockResolvedValue(preview);
  mocks.run
    .mockReset()
    .mockResolvedValue({ status: "imported", imported: 1, skipped: [] });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

const goodFile = JSON.stringify({
  schemaVersion: 1,
  reviews: [
    {
      title: "Matrix",
      source: { provider: "tmdb", id: "movie/603" },
      body: "Una reseña con algo de sustancia sobre la historia. ".repeat(12),
      spoiler: false,
      visibility: "public",
      removed: false,
      createdAt: "2024-03-01T10:00:00.000Z",
      updatedAt: null,
      userId: "someone-else",
    },
  ],
});

function send(
  fields: Record<string, string | File>,
  headers: Record<string, string> = {},
) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  return action({
    request: new Request("https://sagashelf.app/settings/import-reviews", {
      method: "POST",
      headers: { Origin: "https://sagashelf.app", ...headers },
      body,
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs);
}

const jsonFile = (text: string) =>
  new File([text], "sagashelf-reviews.json", { type: "application/json" });

type Answer = { data: Record<string, unknown>; init?: { status?: number } };
const answer = (value: unknown) => value as Answer;

describe("the preview", () => {
  it("reads the file and answers with what would happen, writing nothing", async () => {
    const result = answer(
      await send({ intent: "preview", file: jsonFile(goodFile) }),
    );

    expect(result.data).toEqual({
      ok: true,
      step: "preview",
      preview,
      waitHours: null,
      payload: goodFile,
    });
    expect(mocks.preview).toHaveBeenCalledWith(
      { fake: "database" },
      "user-from-session",
      expect.objectContaining({
        reviews: [expect.objectContaining({ key: "tmdb:movie/603" })],
      }),
    );
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("says how many whole hours are left when the day is taken", async () => {
    mocks.preview.mockResolvedValue({
      ...preview,
      nextAt: new Date(Date.now() + 90 * 60 * 1000).toISOString(),
    });

    const result = answer(
      await send({ intent: "preview", file: jsonFile(goodFile) }),
    );
    expect(result.data.waitHours).toBe(2);
  });

  it("refuses a missing, a broken and a too large file", async () => {
    expect(answer(await send({ intent: "preview" })).data.error).toBe(
      "file_missing",
    );
    expect(
      answer(await send({ intent: "preview", file: jsonFile("nope") })).data
        .error,
    ).toBe("invalid_file");
    // A body bigger than the page sends is refused before it is read.
    const tooBig = answer(
      await send(
        { intent: "preview", file: jsonFile(goodFile) },
        { "Content-Length": String(maxReviewImportBytes + 64 * 1024) },
      ),
    );
    expect([tooBig.data.error, tooBig.init?.status]).toEqual([
      "file_too_large",
      413,
    ]);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});

describe("the import", () => {
  it("imports the file sent again, private unless the person keeps the levels", async () => {
    await send({ intent: "confirm", payload: goodFile });
    await send({ intent: "confirm", payload: goodFile, keepVisibility: "on" });

    expect(mocks.run.mock.calls.map((call) => call[1])).toEqual([
      "user-from-session",
      "user-from-session",
    ]);
    expect(mocks.run.mock.calls.map((call) => call[3])).toEqual([false, true]);
  });

  it("takes back a file near the limit, which the page sends again as multipart", async () => {
    // Quotes and spaces: URL-encoded, this text would be about three times its size.
    const padding = '\\" '.repeat(
      Math.floor((maxReviewImportBytes - 1024) / 3),
    );
    const nearLimit = `{"schemaVersion":1,"reviews":[],"note":"${padding}"}`;

    const result = answer(
      await send({ intent: "confirm", payload: nearLimit }),
    );
    expect(result.data).toMatchObject({ ok: true, step: "done" });
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("answers what was imported", async () => {
    const result = answer(await send({ intent: "confirm", payload: goodFile }));
    expect(result.data).toEqual({
      ok: true,
      step: "done",
      result: { status: "imported", imported: 1, skipped: [] },
    });
  });

  it("refuses a second import the same day with the hours left", async () => {
    mocks.run.mockResolvedValue({
      status: "too_soon",
      nextAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });

    const result = answer(await send({ intent: "confirm", payload: goodFile }));
    expect(result.init?.status).toBe(429);
    expect(result.data).toEqual({ ok: false, error: "too_soon", waitHours: 1 });
  });

  it("refuses a confirmation without the file and a field that is not on the page", async () => {
    expect(answer(await send({ intent: "confirm" })).data.error).toBe(
      "file_missing",
    );
    expect(
      answer(
        await send({ intent: "confirm", payload: goodFile, userId: "other" }),
      ).data.error,
    ).toBe("generic");
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("the guards", () => {
  it("refuses another site before reading the session", async () => {
    const result = answer(
      await send(
        { intent: "preview", file: jsonFile(goodFile) },
        { Origin: "https://evil.test" },
      ),
    );
    expect(result.init?.status).toBe(403);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("is rate limited per person", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    const result = (await send({
      intent: "preview",
      file: jsonFile(goodFile),
    })) as Response;
    expect(result.status).toBe(429);
    expect(mocks.limit.mock.calls[0]?.[0].key).toContain(
      "import-reviews:user-from-session",
    );
  });
});

describe("the loader", () => {
  const load = () =>
    loader({
      request: new Request("https://sagashelf.app/settings/import-reviews"),
      params: {},
      context: {},
    } as unknown as Route.LoaderArgs);

  it("says nothing of a wait when the person may import", async () => {
    expect(await load()).toMatchObject({ waitHours: null });
    expect(mocks.next).toHaveBeenCalledWith(
      { fake: "database" },
      "user-from-session",
    );
  });

  it("counts the hours left of the day", async () => {
    mocks.next.mockResolvedValue(new Date(Date.now() + 23.5 * 3_600_000));
    expect(await load()).toMatchObject({ waitHours: 24 });
  });

  it("keeps the page out of every shared cache", () => {
    const merged = headers({
      loaderHeaders: new Headers(),
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    } as unknown as Route.HeadersArgs);
    expect(new Headers(merged).get("Cache-Control")).toBe("private, no-store");
  });
});
