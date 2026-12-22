import { describe, expect, it } from "vitest";

import { createHttpClient, ProviderError } from "./http";
import { readRefusal } from "./refusal";

/** A body sent in pieces that counts what was asked of it, to see how much is really read. */
function countedBody(pieces: string[]) {
  const state = { pulled: 0, cancelled: false };
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const piece = pieces[state.pulled];
        if (piece === undefined) return controller.close();
        state.pulled += 1;
        controller.enqueue(encoder.encode(piece));
      },
      cancel() {
        state.cancelled = true;
      },
    },
    // Nothing is read ahead, so `pulled` is what the reader asked for.
    { highWaterMark: 0 },
  );
  return { body, state };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    return error as ProviderError;
  }
  throw new Error("Expected the call to fail");
}

const clientFor = (response: () => Response, readRefusals?: boolean) =>
  createHttpClient({
    provider: "demo",
    ratePerSecond: 1000,
    retries: 0,
    fetch: (async () => response()) as unknown as typeof fetch,
    onCall: () => undefined,
    ...(readRefusals === undefined ? {} : { readRefusals }),
  });

describe("readRefusal (SAG-349)", () => {
  it("keeps the start of the body as one line and who answered", async () => {
    const response = new Response(
      `<!DOCTYPE html>\n<html>\n\t<title>Just   a moment...</title>`,
      {
        status: 403,
        headers: {
          Server: "cloudflare",
          "Content-Type": "text/html; charset=UTF-8",
          "cf-mitigated": "challenge",
          "cf-ray": "demo-ray",
        },
      },
    );

    expect(await readRefusal(response)).toEqual({
      body: "<!DOCTYPE html> <html> <title>Just a moment...</title>",
      server: "cloudflare",
      contentType: "text/html; charset=UTF-8",
      mitigated: "challenge",
      ray: true,
    });
  });

  it("cuts a long body at 300 characters and stops reading it", async () => {
    const { body, state } = countedBody(
      Array.from({ length: 50 }, () => "a".repeat(1000)),
    );

    const refusal = await readRefusal(new Response(body, { status: 403 }));

    expect(refusal.body).toBe("a".repeat(300));
    // 2048 bytes are enough: three pieces of 1000, and the other 47 are never asked for.
    expect(state.pulled).toBe(3);
    expect(state.cancelled).toBe(true);
  });

  it("never cuts a character in half and takes out what is not seen", async () => {
    const emoji = String.fromCodePoint(0x1f600);
    const hidden =
      String.fromCodePoint(0) +
      String.fromCodePoint(0x1b) +
      String.fromCodePoint(0x200b) +
      String.fromCodePoint(0x202e);
    const refusal = await readRefusal(
      new Response(`no${hidden}way ${emoji.repeat(400)}`, { status: 403 }),
    );

    expect(refusal.body).toBe(`no way ${emoji.repeat(293)}`);
    expect([...refusal.body]).toHaveLength(300);
  });

  it("answers an empty text for no body, and only what the answer has", async () => {
    expect(await readRefusal(new Response(null, { status: 403 }))).toEqual({
      body: "",
      ray: false,
    });
  });

  it("cuts a long header", async () => {
    const refusal = await readRefusal(
      new Response(null, { status: 403, headers: { Server: "s".repeat(500) } }),
    );

    expect(refusal.server).toBe("s".repeat(100));
  });

  it("stops waiting for a body that stalls when the call runs out of time", async () => {
    const encoder = new TextEncoder();
    let sent = false;
    const body = new ReadableStream<Uint8Array>(
      {
        // One piece, then nothing more and no end.
        pull(controller) {
          if (sent) return new Promise<void>(() => undefined);
          sent = true;
          controller.enqueue(encoder.encode("wait"));
        },
      },
      { highWaterMark: 0 },
    );
    const limit = new AbortController();
    setTimeout(() => limit.abort(), 20);

    expect(
      await readRefusal(new Response(body, { status: 403 }), limit.signal),
    ).toEqual({ body: "wait", ray: false });
  });

  it("reads nothing of a body once the time is over", async () => {
    const { body, state } = countedBody(["late"]);

    const refusal = await readRefusal(
      new Response(body, { status: 403 }),
      AbortSignal.abort(),
    );

    expect(refusal.body).toBe("");
    expect(state.pulled).toBe(0);
  });

  it("does not fail when the body breaks while it is read", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("the connection dropped");
      },
    });

    expect(
      await readRefusal(
        new Response(body, { status: 403, headers: { Server: "demo" } }),
      ),
    ).toEqual({ body: "", server: "demo", ray: false });
  });
});

describe("a client that reads refusals (SAG-349)", () => {
  it("puts what the provider said in the error, not in its message", async () => {
    const client = clientFor(
      () => new Response("blocked by demo", { status: 403 }),
      true,
    );

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error).toMatchObject({ kind: "http", status: 403 });
    expect(error.refusal).toMatchObject({ body: "blocked by demo" });
    expect(error.message).toBe("demo: http 403");
  });

  it.each([429, 500])("reads a %i too", async (code) => {
    const client = clientFor(
      () => new Response("busy", { status: code }),
      true,
    );

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.refusal?.body).toBe("busy");
  });

  it("does not read a 404: it means the provider does not know the id", async () => {
    const { body, state } = countedBody(["not found"]);
    const client = clientFor(() => new Response(body, { status: 404 }), true);

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.status).toBe(404);
    expect(error.refusal).toBeUndefined();
    expect(state.pulled).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it("gives a stalled body of a refusal no more than the time of the call", async () => {
    const body = new ReadableStream<Uint8Array>(
      { pull: () => new Promise<void>(() => undefined) },
      { highWaterMark: 0 },
    );
    const client = createHttpClient({
      provider: "demo",
      ratePerSecond: 1000,
      retries: 0,
      timeoutMs: 30,
      readRefusals: true,
      fetch: (async () =>
        new Response(body, { status: 403 })) as unknown as typeof fetch,
      onCall: () => undefined,
    });

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error).toMatchObject({ status: 403, refusal: { body: "" } });
  });

  it("reads nothing unless the client was told to", async () => {
    const { body, state } = countedBody(["a body that may repeat a key"]);
    const client = clientFor(() => new Response(body, { status: 403 }));

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.status).toBe(403);
    expect(error.refusal).toBeUndefined();
    expect(state.pulled).toBe(0);
    expect(state.cancelled).toBe(true);
  });
});
