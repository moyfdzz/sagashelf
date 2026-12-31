import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/settings.import";
import { action, headers, loader } from "./settings.import";
import { maxImportBytes } from "~server/library/import-limits";

const mocks = vi.hoisted(() => ({
  claim: vi.fn<() => Promise<"ok" | "limit" | "gone">>(),
  progress: vi.fn(),
  requireUser: vi.fn(),
  previewImport: vi.fn(),
  runImport: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  openLimit:
    vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getMediaProviders: () => [{ id: "tmdb" }],
  getWriteLimiter: () => ({ limit: mocks.limit }),
  getOpenLimiter: () => ({ limit: mocks.openLimit }),
  getClerkKeys: () => ({
    publishableKey: "publishable-key-for-tests",
    secretKey: "secret-for-tests",
  }),
}));
vi.mock("~server/library/import", () => ({
  previewImport: mocks.previewImport,
  runImport: mocks.runImport,
}));
vi.mock("~server/db/title-budget", () => ({
  claimTitleFetch: mocks.claim,
  titleFetchesPerDay: 300,
}));
vi.mock("~server/db/import-queue", () => ({
  latestImportProgress: mocks.progress,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
  getLocale: () => "en",
}));

const preview = {
  perDay: 300,
  add: 1,
  exists: 0,
  fetch: 0,
  shared: { public: 1, friends: 0 },
  skipped: [],
};
const result = { added: 1, replaced: 0, kept: 0, queued: 0, skipped: [] };

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user-from-session" });
  mocks.previewImport.mockReset().mockResolvedValue(preview);
  mocks.runImport.mockReset().mockResolvedValue(result);
  mocks.claim.mockReset().mockResolvedValue("ok");
  mocks.progress.mockReset().mockResolvedValue(null);
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.openLimit.mockReset().mockResolvedValue({ success: true });
});

const goodFile = JSON.stringify({
  schemaVersion: 1,
  libraryEntries: [
    {
      title: "Matrix",
      source: { provider: "tmdb", id: "movie/603" },
      status: "completed",
      progress: 0,
      score: 9,
      startedAt: null,
      finishedAt: null,
      notes: null,
      viewings: [],
      userId: "someone-else",
      visibility: "public",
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
    request: new Request("https://sagashelf.app/settings/import", {
      method: "POST",
      headers: { Origin: "https://sagashelf.app", ...headers },
      body,
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs);
}

const jsonFile = (text: string) =>
  new File([text], "sagashelf.json", { type: "application/json" });

async function statusOf(promise: Promise<unknown>) {
  try {
    const answer = await promise;
    return (
      (answer as { init?: { status: number } }).init?.status ??
      (answer as Response).status
    );
  } catch (thrown) {
    return (
      (thrown as { init?: { status: number } }).init?.status ??
      (thrown as Response).status
    );
  }
}

describe("the preview", () => {
  it("reads the file and answers with what would happen, writing nothing", async () => {
    const answer = await send({ intent: "preview", file: jsonFile(goodFile) });

    expect(answer).toMatchObject({
      data: { ok: true, step: "preview", preview, payload: goodFile },
    });
    expect(mocks.previewImport).toHaveBeenCalledTimes(1);
    expect(mocks.runImport).not.toHaveBeenCalled();
  });

  it("uses the person of the session, whatever the file says", async () => {
    await send({ intent: "preview", file: jsonFile(goodFile) });

    expect(mocks.previewImport.mock.calls[0]?.[1]).toBe("user-from-session");
    const parsedEntries = mocks.previewImport.mock.calls[0]?.[2].entries;
    expect(JSON.stringify(parsedEntries)).not.toContain("someone-else");
  });

  it("answers with a code for a file that is not valid, a missing file and a version it does not know", async () => {
    expect(
      await send({ intent: "preview", file: jsonFile("not json") }),
    ).toMatchObject({ init: { status: 400 }, data: { error: "invalid_file" } });
    expect(await send({ intent: "preview" })).toMatchObject({
      init: { status: 400 },
      data: { error: "file_missing" },
    });
    expect(
      await send({
        intent: "preview",
        file: jsonFile(
          JSON.stringify({ schemaVersion: 9, libraryEntries: [] }),
        ),
      }),
    ).toMatchObject({ data: { error: "unsupported_version" } });
    expect(mocks.previewImport).not.toHaveBeenCalled();
  });

  it("reads a CSV, and names the columns one lacks (SAG-52)", async () => {
    const csv = "title,type,year\nDark,series,2017\n";
    const answer = await send({
      intent: "preview",
      file: new File([csv], "export.csv", { type: "text/csv" }),
    });

    expect(answer).toMatchObject({
      data: { ok: true, step: "preview", payload: csv },
    });
    expect(
      mocks.previewImport.mock.calls[0]?.[2].toMatch.map(
        ({ entry }: { entry: { match: unknown } }) => entry.match,
      ),
    ).toEqual([{ kind: "tv", title: "Dark", year: 2017, anime: false }]);
    expect(
      await send({
        intent: "preview",
        file: new File(["title,status\nX,completed\n"], "x.csv"),
      }),
    ).toMatchObject({ init: { status: 400 }, data: { error: "csv_columns" } });
  });

  it("refuses a file over the limit", async () => {
    const big = jsonFile(" ".repeat(maxImportBytes + 1));

    expect(await send({ intent: "preview", file: big })).toMatchObject({
      init: { status: 413 },
      data: { error: "file_too_large" },
    });
  });
});

describe("the import", () => {
  it("reads the file again and imports it, with the choice to replace", async () => {
    const answer = await send({
      intent: "confirm",
      payload: goodFile,
      replace: "on",
    });

    expect(answer).toMatchObject({
      data: { ok: true, step: "done", result },
    });
    expect(mocks.runImport).toHaveBeenCalledWith(
      expect.anything(),
      "user-from-session",
      expect.objectContaining({ entries: expect.any(Array) }),
      { replace: true, keepVisibility: false, locale: "en" },
    );
  });

  it("does not replace, and keeps nothing public, unless asked", async () => {
    await send({ intent: "confirm", payload: goodFile });

    expect(mocks.runImport.mock.calls[0]?.[3]).toMatchObject({
      replace: false,
      keepVisibility: false,
    });
  });

  it("keeps the visibility of the file only when the person checks the box", async () => {
    await send({
      intent: "confirm",
      payload: goodFile,
      keepVisibility: "on",
    });

    expect(mocks.runImport.mock.calls[0]?.[3]).toMatchObject({
      keepVisibility: true,
    });
  });

  it("gives the upload no way to spend the budget of new titles: the queue does it later (SAG-241)", async () => {
    await send({ intent: "confirm", payload: goodFile });
    const deps = mocks.runImport.mock.calls[0]?.[0] as Record<string, unknown>;

    expect(Object.keys(deps).sort()).toEqual(["db", "providers"]);
    expect(mocks.openLimit).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("does not spend the open limit for a preview, which asks no provider", async () => {
    await send({ intent: "preview", file: jsonFile(goodFile) });

    expect(mocks.openLimit).not.toHaveBeenCalled();
  });

  it("says why when the person already has as many titles waiting as one may have (SAG-368)", async () => {
    mocks.runImport.mockResolvedValue("queue_full");

    expect(await send({ intent: "confirm", payload: goodFile })).toMatchObject({
      init: { status: 409 },
      data: { error: "queue_full" },
    });
  });

  it("says why when another import of the person is being written, or the imports of the day are spent (SAG-368)", async () => {
    mocks.runImport.mockResolvedValue("busy");
    expect(await send({ intent: "confirm", payload: goodFile })).toMatchObject({
      init: { status: 409 },
      data: { ok: false, error: "busy" },
    });

    mocks.runImport.mockResolvedValue("day_limit");
    expect(await send({ intent: "confirm", payload: goodFile })).toMatchObject({
      init: { status: 429 },
      data: { ok: false, error: "day_limit" },
    });
  });

  it("imports a file the preview takes when its line breaks made the text sent back pass the limit (SAG-368)", async () => {
    // A valid file written with one short line for each character of a long note, padded to the
    // limit of a file to the byte. A browser sends each line break of a field as two bytes, so the
    // text comes back well over that limit.
    const lineFeed = String.fromCharCode(10);
    const lines = 400_000;
    const head = `{"schemaVersion":1,"libraryEntries":[${goodFile.slice(
      goodFile.indexOf("[") + 1,
      goodFile.lastIndexOf("]"),
    )}]${lineFeed.repeat(lines)}`;
    const file = `${head}${" ".repeat(maxImportBytes - head.length - 1)}}`;
    expect(new TextEncoder().encode(file).length).toBe(maxImportBytes);
    const sent = file.replaceAll(lineFeed, String.fromCharCode(13, 10));
    expect(new TextEncoder().encode(sent).length).toBe(maxImportBytes + lines);

    expect(await send({ intent: "confirm", payload: sent })).toMatchObject({
      data: { ok: true, step: "done" },
    });
    // The file was read: its one entry reached the import.
    expect(mocks.runImport.mock.calls[0]?.[2].entries).toHaveLength(1);
  });

  it("takes the text of a file of the limit made of nothing but line breaks, twice its size once sent", async () => {
    const sent = String.fromCharCode(13, 10).repeat(maxImportBytes);
    const answer = await send({ intent: "confirm", payload: sent });

    // Read, and found not to be a file of ours: its size did not refuse it.
    expect(answer).toMatchObject({
      init: { status: 400 },
      data: { error: "invalid_file" },
    });
  });

  it("refuses a text sent back that was over the limit as a file", async () => {
    expect(
      await send({
        intent: "confirm",
        payload: " ".repeat(maxImportBytes + 1),
      }),
    ).toMatchObject({
      init: { status: 413 },
      data: { error: "file_too_large" },
    });
    expect(mocks.runImport).not.toHaveBeenCalled();
  });

  it("validates the file again, so a changed payload is not trusted", async () => {
    expect(
      await send({ intent: "confirm", payload: '{"schemaVersion":1}' }),
    ).toMatchObject({ data: { error: "invalid_file" } });
    expect(mocks.runImport).not.toHaveBeenCalled();
  });
});

describe("who may ask", () => {
  it("refuses a request from another site", async () => {
    expect(
      await statusOf(
        send(
          { intent: "preview", file: jsonFile(goodFile) },
          { Origin: "https://evil.example" },
        ),
      ),
    ).toBe(403);
    expect(mocks.previewImport).not.toHaveBeenCalled();
  });

  it("refuses a body over the limit before reading it", async () => {
    expect(
      await statusOf(
        send(
          { intent: "preview", file: jsonFile(goodFile) },
          { "Content-Length": String(maxImportBytes * 3) },
        ),
      ),
    ).toBe(413);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("limits the writes per person", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    expect(
      await statusOf(send({ intent: "preview", file: jsonFile(goodFile) })),
    ).toBe(429);
    expect(mocks.limit.mock.calls[0]?.[0].key).toContain(
      "import:user-from-session",
    );
    expect(mocks.previewImport).not.toHaveBeenCalled();
  });

  it("refuses a field the form does not have", async () => {
    expect(
      await send({ intent: "confirm", payload: goodFile, userId: "other" }),
    ).toMatchObject({ init: { status: 400 }, data: { error: "generic" } });
    expect(mocks.runImport).not.toHaveBeenCalled();
  });
});

describe("the headers", () => {
  it("are never kept by a shared cache", () => {
    const merged = headers({
      actionHeaders: new Headers(),
      loaderHeaders: new Headers(),
    } as unknown as Route.HeadersArgs);

    expect(merged.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("the loader (SAG-241)", () => {
  const load = () =>
    loader({
      request: new Request("https://sagashelf.app/settings/import"),
      params: {},
      context: {},
    } as unknown as Route.LoaderArgs);

  it("sends the latest import of the person from the session, with the pace of the queue", async () => {
    const createdAt = new Date("2026-11-10T12:00:00Z");
    mocks.progress.mockResolvedValue({
      createdAt,
      total: 10,
      added: 4,
      replaced: 0,
      kept: 0,
      pending: 5,
      skippedCount: 1,
      skipped: [{ title: "A", reason: "not_found" }],
    });

    const loaded = (await load()) as unknown as {
      perDay: number;
      progress: { createdAt: string; pending: number };
    };

    expect(mocks.progress).toHaveBeenCalledWith(
      { fake: "database" },
      "user-from-session",
      1,
    );
    expect(loaded.perDay).toBe(300);
    expect(loaded.progress).toMatchObject({
      createdAt: createdAt.toISOString(),
      pending: 5,
    });
  });

  it("asks for the page of the titles that did not come in, kept inside the range", async () => {
    const at = (query: string) =>
      loader({
        request: new Request(`https://sagashelf.app/settings/import${query}`),
        params: {},
        context: {},
      } as unknown as Route.LoaderArgs);

    await at("?page=3");
    await at("?page=0");
    await at("?page=nope");
    await at("?page=100000");

    expect(mocks.progress.mock.calls.map((call) => call[2])).toEqual([
      3, 1, 1, 100,
    ]);
  });

  it("sends no progress for a person who never imported", async () => {
    expect(
      ((await load()) as unknown as { progress: unknown }).progress,
    ).toBeNull();
  });
});
