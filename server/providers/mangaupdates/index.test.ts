import { describe, expect, it } from "vitest";

import { mswServer } from "../../testing/msw";
import {
  berserkSeriesId,
  brokenSeriesId,
  failingSeriesId,
  chainsawManSeriesId,
  limitedSeriesId,
  mangaupdatesHandlers,
  missingSeriesId,
  refusedSeriesId,
  type SeenSeries,
} from "../../testing/mangaupdates";
import { providerUserAgent, ProviderError } from "../http";
import { createMangaupdatesClientWithDefaults } from ".";

// No pauses between retries, so the tests are quick.
const fast = { sleep: async () => undefined };

function setup(seen: SeenSeries[] = []) {
  mswServer.use(...mangaupdatesHandlers(seen));
  return createMangaupdatesClientWithDefaults(fast);
}

describe("the MangaUpdates client (SAG-327)", () => {
  it("asks for the series by its id, with the shared User-Agent", async () => {
    const seen: SeenSeries[] = [];
    const client = setup(seen);

    expect(await client.getSeries(berserkSeriesId)).toEqual({
      volumeCount: 43,
      final: false,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.id).toBe(String(berserkSeriesId));
    expect(seen[0]?.headers.get("user-agent")).toBe(providerUserAgent);
  });

  it("says the volumes of a complete series are all out", async () => {
    expect(await setup().getSeries(chainsawManSeriesId)).toEqual({
      volumeCount: 24,
      final: true,
    });
  });

  it("answers null for a series MangaUpdates does not know", async () => {
    expect(await setup().getSeries(missingSeriesId)).toBeNull();
  });

  it("refuses an answer that is not a series", async () => {
    await expect(setup().getSeries(brokenSeriesId)).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("tries a series once more after a 5xx, and no more (SAG-339)", async () => {
    const seen: SeenSeries[] = [];
    await expect(setup(seen).getSeries(failingSeriesId)).rejects.toMatchObject({
      provider: "mangaupdates",
      status: 503,
    });
    expect(seen).toHaveLength(2);
  });

  it("keeps what came with a refusal, for the log of the job (SAG-349)", async () => {
    const seen: SeenSeries[] = [];

    const error: unknown = await setup(seen)
      .getSeries(refusedSeriesId)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      kind: "http",
      status: 403,
      refusal: {
        server: "demo-edge",
        contentType: "text/html; charset=UTF-8",
        mitigated: "challenge",
        ray: true,
      },
    });
    const body = (error as ProviderError).refusal?.body ?? "";
    expect(
      body.startsWith("<!DOCTYPE html> <html><title>Blocked</title>"),
    ).toBe(true);
    expect([...body]).toHaveLength(300);
    // A 403 is not tried again.
    expect(seen).toHaveLength(1);
  });

  it("never asks about an id that is not a plain number", async () => {
    const seen: SeenSeries[] = [];
    const client = setup(seen);

    for (const id of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(await client.getSeries(id)).toBeNull();
    }
    expect(seen).toHaveLength(0);
  });

  it("stops at a 429 without trying again, and keeps quiet afterwards", async () => {
    const seen: SeenSeries[] = [];
    const client = setup(seen);

    await expect(client.getSeries(limitedSeriesId)).rejects.toMatchObject({
      kind: "http",
      status: 429,
    });
    // The circuit is open: the next call is not even sent.
    await expect(client.getSeries(berserkSeriesId)).rejects.toBeInstanceOf(
      ProviderError,
    );

    expect(seen).toHaveLength(1);
  });
});
