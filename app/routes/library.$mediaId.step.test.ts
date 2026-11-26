import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/library.$mediaId.step";
import { action, loader } from "./library.$mediaId.step";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getEntry: vi.fn(),
  getSeasonCounts: vi.fn(),
  saveEntry: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/db/library", () => ({
  getEntry: mocks.getEntry,
  getSeasonCounts: mocks.getSeasonCounts,
  saveEntry: mocks.saveEntry,
  totalEpisodes: (seasons: { episodes: number }[]) =>
    seasons.reduce((sum, season) => sum + season.episodes, 0),
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));

const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

const stored = {
  mediaId,
  title: "Ataque a los Titanes",
  type: "anime",
  status: "in_progress",
  progress: 2,
  progressUnit: null,
  progressTotal: null,
  score: 8,
  startedAt: "2026-01-02",
  finishedAt: null,
  notes: "nota",
  visibility: "private",
  version: "2026-11-01 10:00:00.123456",
};

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user-1" });
  mocks.getEntry.mockReset().mockResolvedValue(stored);
  mocks.getSeasonCounts.mockReset().mockResolvedValue([
    { number: 1, episodes: 2 },
    { number: 2, episodes: 2 },
  ]);
  mocks.saveEntry.mockReset().mockResolvedValue("saved");
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

function send(
  headers: Record<string, string> = {},
  id = mediaId,
  body: BodyInit | null = new URLSearchParams({}),
) {
  return action({
    request: new Request(`https://sagashelf.app/library/${id}/step`, {
      method: "POST",
      headers: { Origin: "https://sagashelf.app", ...headers },
      body,
    }),
    params: { mediaId: id },
    context: {},
  } as unknown as Route.ActionArgs);
}

describe("the quick step of a library entry", () => {
  it("adds one to the progress of the person of the session and says so", async () => {
    const result = await send();

    expect(mocks.saveEntry).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      mediaId,
      expect.objectContaining({ progress: 3, status: "in_progress" }),
      expect.objectContaining({ version: "2026-11-01 10:00:00.123456" }),
    );
    expect(result).toMatchObject({
      init: { headers: { "Cache-Control": "private, no-store" } },
      data: { ok: true, progress: 3, status: "in_progress" },
    });
  });

  it("completes the title at the last episode, as the editor does", async () => {
    mocks.getEntry.mockResolvedValue({ ...stored, progress: 3 });

    const result = await send();

    expect(mocks.saveEntry).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      mediaId,
      expect.objectContaining({ progress: 4, status: "completed" }),
      expect.objectContaining({ version: "2026-11-01 10:00:00.123456" }),
    );
    expect(result).toMatchObject({
      data: { ok: true, progress: 4, status: "completed" },
    });
  });

  it("finishes on the day of the person's own zone, not of UTC (SAG-214)", async () => {
    // 8 pm in Mexico City is 02:00 UTC of the next day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T02:00:00Z"));
    try {
      const finishedOn = async (timeZone: string | null) => {
        mocks.saveEntry.mockClear();
        mocks.requireUser.mockResolvedValue({ id: "user-1", timeZone });
        mocks.getEntry.mockResolvedValue({ ...stored, progress: 3 });
        await send();
        return mocks.saveEntry.mock.calls[0]?.[3]?.finishedAt;
      };
      expect(await finishedOn("America/Mexico_City")).toBe("2026-11-25");
      expect(await finishedOn("UTC")).toBe("2026-11-26");
      expect(await finishedOn(null)).toBe("2026-11-25");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with data, not an error, when the title is already at its end", async () => {
    mocks.getEntry.mockResolvedValue({ ...stored, progress: 4 });

    const result = await send();

    expect(result).toMatchObject({
      init: { status: 400 },
      data: { ok: false, error: "too_high" },
    });
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("counts the pages of a book against its total", async () => {
    mocks.getEntry.mockResolvedValue({
      ...stored,
      type: "book",
      progress: 319,
      progressUnit: "pages",
      progressTotal: 320,
    });
    mocks.getSeasonCounts.mockResolvedValue([]);

    await send();

    expect(mocks.saveEntry).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      mediaId,
      expect.objectContaining({ progress: 320, status: "completed" }),
      expect.objectContaining({ version: "2026-11-01 10:00:00.123456" }),
    );
  });

  it("answers 404 as data when the person has no such entry, which is also what somebody else's looks like", async () => {
    mocks.getEntry.mockResolvedValue(null);

    expect(await send()).toMatchObject({
      init: { status: 404 },
      data: { ok: false, error: "invalid_request" },
    });
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("answers 404 as data when the entry disappears between reading and writing", async () => {
    mocks.saveEntry.mockResolvedValue("missing");

    expect(await send()).toMatchObject({ init: { status: 404 } });
  });

  it("reads the entry again and steps on what is there now when it changed before the write", async () => {
    mocks.saveEntry
      .mockResolvedValueOnce("conflict")
      .mockResolvedValueOnce("saved");
    mocks.getEntry.mockResolvedValueOnce(stored).mockResolvedValueOnce({
      ...stored,
      progress: 3,
      version: "2026-11-01 10:00:01.000000",
    });

    const result = await send();

    expect(mocks.saveEntry).toHaveBeenLastCalledWith(
      { fake: "database" },
      "user-1",
      mediaId,
      expect.objectContaining({ progress: 4 }),
      expect.objectContaining({ version: "2026-11-01 10:00:01.000000" }),
    );
    expect(result).toMatchObject({ data: { ok: true, progress: 4 } });
  });

  it("gives up with 409 when the entry keeps changing", async () => {
    mocks.saveEntry.mockResolvedValue("conflict");

    expect(await send()).toMatchObject({
      init: { status: 409 },
      data: { ok: false, error: "failed" },
    });
    expect(mocks.saveEntry).toHaveBeenCalledTimes(5);
  });

  it("answers 404 for an id that is not an id, without asking the database", async () => {
    expect(await send({}, "not-an-id")).toMatchObject({
      init: { status: 404 },
    });
    expect(mocks.getEntry).not.toHaveBeenCalled();
  });

  it("sends a form without JavaScript back to the entry, not a bare 409, when the entry keeps changing", async () => {
    mocks.saveEntry.mockResolvedValue("conflict");

    const response = (await send({
      "Sec-Fetch-Dest": "document",
    })) as Response;

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(`/library/${mediaId}`);
  });

  it("asks for the episodes of the title once, however many tries it takes, and not at all for no entry", async () => {
    mocks.saveEntry
      .mockResolvedValueOnce("conflict")
      .mockResolvedValueOnce("saved");
    await send();
    expect(mocks.getSeasonCounts).toHaveBeenCalledTimes(1);

    mocks.getSeasonCounts.mockClear();
    mocks.getEntry.mockResolvedValue(null);
    await send();
    expect(mocks.getSeasonCounts).not.toHaveBeenCalled();
  });

  it("sends a form without JavaScript back to the library, and a failed one to the entry", async () => {
    const document = { "Sec-Fetch-Dest": "document" };

    const done = (await send(document)) as Response;
    mocks.getEntry.mockResolvedValue({ ...stored, progress: 4 });
    const failed = (await send(document)) as Response;

    expect(done.status).toBe(303);
    expect(done.headers.get("Location")).toBe("/library");
    expect(failed.status).toBe(303);
    expect(failed.headers.get("Location")).toBe(`/library/${mediaId}`);
  });

  it("sends a form without JavaScript back to the title page or the library it came from", async () => {
    const document = { "Sec-Fetch-Dest": "document" };
    const from = async (referer: string) =>
      ((await send({ ...document, Referer: referer })) as Response).headers.get(
        "Location",
      );

    expect(
      await from("https://sagashelf.app/media/series/the-pitt-01a17ed1"),
    ).toBe("/media/series/the-pitt-01a17ed1");
    expect(await from("https://sagashelf.app/library?type=book&q=dune")).toBe(
      "/library?type=book&q=dune",
    );
    // Anything else, and another site, goes to the plain library.
    expect(await from("https://sagashelf.app/search?q=dune")).toBe("/library");
    expect(await from("https://evil.example/library?type=book")).toBe(
      "/library",
    );
  });

  it("refuses a form sent from another site, before looking at the session", async () => {
    const result = await send({ Origin: "https://evil.example" });

    expect(result).toMatchObject({ init: { status: 403 } });
    expect(mocks.requireUser).not.toHaveBeenCalled();
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("refuses a body that is too big", async () => {
    const result = await send({ "Content-Length": "5000" });

    expect(result).toMatchObject({ init: { status: 413 } });
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("is rate limited per person, with the same limiter as the editor", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    const result = (await send()) as Response;

    expect(result.status).toBe(429);
    expect(mocks.limit).toHaveBeenCalledWith({
      key: expect.stringContaining("library:user-1"),
    });
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("needs a session: the person never comes from the form", async () => {
    mocks.requireUser.mockRejectedValue(new Response(null, { status: 302 }));

    await expect(send()).rejects.toBeInstanceOf(Response);
    expect(mocks.saveEntry).not.toHaveBeenCalled();
  });

  it("is only for a POST", () => {
    expect(() => loader()).toThrowError();
  });
});
