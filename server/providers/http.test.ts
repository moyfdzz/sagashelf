import { describe, expect, it, vi } from "vitest";

import { z } from "zod";

import { takeProviderCalls, type ProviderCall } from "./call-log";
import {
  createHttpClient,
  isRefusal,
  outcomeOf,
  ProviderError,
  providerUserAgent,
} from "./http";

const ok = (body: unknown = { ok: true }) =>
  new Response(JSON.stringify(body), { status: 200 });
const status = (code: number) => new Response("{}", { status: code });

/** A client with a fake clock, so no test waits for real time. */
function setup(
  fetchImpl: typeof fetch,
  options: Partial<Parameters<typeof createHttpClient>[0]> = {},
) {
  let time = 1_000_000;
  const sleeps: number[] = [];
  const client = createHttpClient({
    provider: "demo",
    ratePerSecond: 1000,
    fetch: fetchImpl,
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    random: () => 1,
    ...options,
  });
  return {
    client,
    sleeps,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    return error as ProviderError;
  }
  throw new Error("Expected the call to fail");
}

describe("getJson", () => {
  it("returns the JSON and sends the User-Agent, the headers and a GET", async () => {
    const fetchMock = vi.fn(async () => ok({ a: 1 }));
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      headers: { Authorization: "Bearer demo-token" },
    });

    expect(await client.getJson("https://api.test/x")).toEqual({ a: 1 });

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({
      "User-Agent": providerUserAgent,
      Authorization: "Bearer demo-token",
    });
  });

  it("identifies the app and a way to reach its owner", () => {
    expect(providerUserAgent).toContain("SagaShelf");
    expect(providerUserAgent).toContain("contact@sagashelf.app");
  });

  it("retries a server error and answers when the next try works", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(ok({ done: true }));
    const { client, sleeps } = setup(fetchMock as unknown as typeof fetch);

    expect(await client.getJson("https://api.test/x")).toEqual({ done: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 200 ms with the random factor at its top: a pause between half and the whole value.
    expect(sleeps).toContain(200);
  });

  it("pauses longer before each retry and gives up after the retries", async () => {
    const fetchMock = vi.fn(async () => status(500));
    const { client, sleeps } = setup(fetchMock as unknown as typeof fetch, {
      retries: 2,
    });

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.kind).toBe("http");
    expect(error.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps.filter((ms) => ms >= 200)).toEqual([200, 400]);
  });

  it("retries a 429 too", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(429))
      .mockResolvedValueOnce(ok());
    const { client } = setup(fetchMock as unknown as typeof fetch);

    await client.getJson("https://api.test/x");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a request that was wrong (404, 401)", async () => {
    for (const code of [404, 401]) {
      const fetchMock = vi.fn(async () => status(code));
      const { client } = setup(fetchMock as unknown as typeof fetch);

      const error = await failureOf(client.getJson("https://api.test/x"));

      expect(error.status).toBe(code);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("gives up with a timeout when the provider does not answer in time", async () => {
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      timeoutMs: 15,
      retries: 0,
    });

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.kind).toBe("timeout");
  });

  it("does not retry when the caller cancels", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const { client } = setup(fetchMock as unknown as typeof fetch);

    await failureOf(
      client.getJson("https://api.test/x", { signal: controller.signal }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never puts the URL, the token or the body in the error", async () => {
    const fetchMock = vi.fn(
      async () => new Response("secret-body demo-token", { status: 500 }),
    );
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      headers: { Authorization: "Bearer demo-token" },
      retries: 0,
    });

    const error = await failureOf(
      client.getJson("https://api.test/x?key=secret-key"),
    );

    expect(error.message).toBe("demo: http 500");
    expect(JSON.stringify(error)).not.toContain("secret");
    expect(error.message).not.toContain("demo-token");
  });
});

describe("what is read from an answer (SAG-185)", () => {
  const schema = z.object({ id: z.number() });

  it("refuses an answer that is not the shape that is read, and does not retry it", async () => {
    const fetchMock = vi.fn(async () => ok({ name: "no id" }));
    const { client } = setup(fetchMock as unknown as typeof fetch);

    const error = await failureOf(
      client.getJson("https://api.test/x", { schema }),
    );

    expect(error.kind).toBe("invalid");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives the checked answer when it fits the schema", async () => {
    const fetchMock = vi.fn(async () => ok({ id: 7, more: "kept out" }));
    const { client } = setup(fetchMock as unknown as typeof fetch);

    expect(await client.getJson("https://api.test/x", { schema })).toEqual({
      id: 7,
    });
  });

  it("refuses a body over the limit before it is all read", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(100).fill(32));
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      maxBodyBytes: 1000,
    });

    const error = await failureOf(client.getJson("https://api.test/x"));

    expect(error.kind).toBe("invalid");
    // The stream never ends, so reading it all would have run for ever.
    expect(pulls).toBeLessThan(20);
  });
});

describe("rate limit", () => {
  it("waits for a free place when the bucket is empty", async () => {
    const fetchMock = vi.fn(async () => ok());
    const { client, sleeps } = setup(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 2,
      burst: 1,
    });

    await client.getJson("https://api.test/1");
    await client.getJson("https://api.test/2");

    // At 2 per second the second call waits half a second.
    expect(sleeps).toEqual([500]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("spaces calls made at the same time instead of sending them together", async () => {
    const fetchMock = vi.fn(async () => ok());
    const waits: number[] = [];
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 2,
      burst: 2,
      maxWaitMs: 10_000,
      // The clock stands still, so every caller sees the same instant.
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await client.getJson("https://api.test/a");
    await client.getJson("https://api.test/b");

    await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => client.getJson(`https://api.test/${n}`)),
    );

    // At 2 a second each call leaves half a second after the one before.
    expect(waits).toEqual([500, 1000, 1500, 2000, 2500, 3000]);
  });

  it("refuses to wait longer than it is allowed to", async () => {
    const fetchMock = vi.fn(async () => ok());
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 1,
      burst: 1,
      maxWaitMs: 100,
    });
    await client.getJson("https://api.test/1");

    const error = await failureOf(client.getJson("https://api.test/2"));

    expect(error.kind).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives its place back when a call is refused for waiting too long", async () => {
    const fetchMock = vi.fn(async () => ok());
    const waits: number[] = [];
    const { client } = setup(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 1,
      burst: 1,
      maxWaitMs: 1500,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await client.getJson("https://api.test/1");

    const results = await Promise.allSettled(
      [2, 3, 4].map((n) => client.getJson(`https://api.test/${n}`)),
    );
    // Calls 2 and 3 queue (1000 ms, 2000 ms is over the limit): refused calls
    // must not push the line further, so the next one still waits 2000 ms.
    expect(results.map((r) => r.status)).toEqual([
      "fulfilled",
      "rejected",
      "rejected",
    ]);
    expect(waits).toEqual([1000]);
    await expect(client.getJson("https://api.test/5")).rejects.toMatchObject({
      kind: "rate_limited",
    });
    expect(waits).toEqual([1000]);
  });

  it("does not count a call it never sent against the provider", async () => {
    const fetchMock = vi.fn(async () => ok());
    const { client, advance } = setup(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 1,
      burst: 1,
      maxWaitMs: 100,
      failureThreshold: 1,
    });
    await client.getJson("https://api.test/1");
    await failureOf(client.getJson("https://api.test/2"));
    advance(1500);

    // The circuit did not open: the next call goes through.
    expect(await client.getJson("https://api.test/3")).toEqual({ ok: true });
  });
});

describe("circuit breaker", () => {
  const breaker = { retries: 0, failureThreshold: 3, openMs: 30_000 };

  it("stops calling a provider that keeps failing, then tries again later", async () => {
    const fetchMock = vi.fn(async () => status(503));
    const { client, advance } = setup(
      fetchMock as unknown as typeof fetch,
      breaker,
    );

    for (let i = 0; i < 3; i += 1) {
      await failureOf(client.getJson("https://api.test/x"));
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Open: the call is refused without being sent.
    const refused = await failureOf(client.getJson("https://api.test/x"));
    expect(refused.kind).toBe("circuit_open");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // After the pause one call goes through to see whether the provider is back.
    advance(30_001);
    fetchMock.mockImplementation(async () => ok({ back: true }));
    expect(await client.getJson("https://api.test/x")).toEqual({ back: true });
    expect(await client.getJson("https://api.test/x")).toEqual({ back: true });
  });

  it("does not stay shut when the call that tests the provider gets an answer that is not valid (SAG-185)", async () => {
    const fetchMock = vi.fn(async () => status(503));
    const { client, advance } = setup(
      fetchMock as unknown as typeof fetch,
      breaker,
    );
    for (let i = 0; i < 3; i += 1) {
      await failureOf(client.getJson("https://api.test/x"));
    }

    advance(30_001);
    fetchMock.mockImplementation(async () => ok({ name: "no id" }));
    const invalid = await failureOf(
      client.getJson("https://api.test/x", {
        schema: z.object({ id: z.number() }),
      }),
    );
    expect(invalid.kind).toBe("invalid");

    // The provider answered, so the circuit closed and the next call goes out.
    expect(await client.getJson("https://api.test/x")).toEqual({
      name: "no id",
    });
  });

  it("opens again when the call that tests the provider fails", async () => {
    const fetchMock = vi.fn(async () => status(500));
    const { client, advance } = setup(
      fetchMock as unknown as typeof fetch,
      breaker,
    );
    for (let i = 0; i < 3; i += 1) {
      await failureOf(client.getJson("https://api.test/x"));
    }

    advance(30_001);
    await failureOf(client.getJson("https://api.test/x"));
    const refused = await failureOf(client.getJson("https://api.test/x"));

    expect(refused.kind).toBe("circuit_open");
  });

  it("lets another call test the provider when the caller cancels the call that tested it (SAG-339)", async () => {
    const fetchMock = vi.fn(async () => status(503));
    const { client, advance } = setup(
      fetchMock as unknown as typeof fetch,
      breaker,
    );
    for (let i = 0; i < 3; i += 1) {
      await failureOf(client.getJson("https://api.test/x"));
    }

    advance(30_001);
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await failureOf(
      client.getJson("https://api.test/x", { signal: controller.signal }),
    );

    // Nothing was learned, so the next call tests the provider instead of being refused.
    fetchMock.mockImplementation(async () => ok({ back: true }));
    expect(await client.getJson("https://api.test/x")).toEqual({ back: true });
  });

  it("is not opened by answers that say the request was wrong", async () => {
    const fetchMock = vi.fn(async () => status(404));
    const { client } = setup(fetchMock as unknown as typeof fetch, breaker);

    for (let i = 0; i < 6; i += 1) {
      const error = await failureOf(client.getJson("https://api.test/x"));
      expect(error.status).toBe(404);
    }
  });

  it("starts counting again after a success", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(ok())
      .mockResolvedValue(status(500));
    const { client } = setup(fetchMock as unknown as typeof fetch, breaker);

    await failureOf(client.getJson("https://api.test/x"));
    await failureOf(client.getJson("https://api.test/x"));
    await client.getJson("https://api.test/x");
    await failureOf(client.getJson("https://api.test/x"));
    await failureOf(client.getJson("https://api.test/x"));

    // Two failures after the success: still below three, so the call is sent.
    const error = await failureOf(client.getJson("https://api.test/x"));
    expect(error.kind).toBe("http");
  });
});

describe("stopOnStatus (a provider that bans an address that keeps asking)", () => {
  it("never retries those statuses and opens the circuit at once", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => status(429));
    const { client } = setup(fetchImpl, { stopOnStatus: [429, 403] });

    const first = await failureOf(client.getJson("https://x.test/a"));
    const second = await failureOf(client.getJson("https://x.test/a"));

    expect(first.status).toBe(429);
    // One call, not three: no retry; and the second call is not even sent.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(second.kind).toBe("circuit_open");
  });

  it("does the same with a 403", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => status(403));
    const { client } = setup(fetchImpl, { stopOnStatus: [429, 403] });

    await failureOf(client.getJson("https://x.test/a"));
    const again = await failureOf(client.getJson("https://x.test/a"));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(again.kind).toBe("circuit_open");
  });

  it("tests the provider again after the pause, and closes the circuit when it answers", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(status(429))
      .mockImplementation(async () => ok({ back: true }));
    const { client, advance } = setup(fetchImpl, {
      stopOnStatus: [429],
      stopMs: 60_000,
    });

    await failureOf(client.getJson("https://x.test/a"));
    advance(59_000);
    expect((await failureOf(client.getJson("https://x.test/a"))).kind).toBe(
      "circuit_open",
    );
    advance(2_000);

    expect(await client.getJson("https://x.test/a")).toEqual({ back: true });
    expect(await client.getJson("https://x.test/a")).toEqual({ back: true });
  });

  it("leaves a client without the option as it was: a 429 is retried", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(status(429))
      .mockResolvedValueOnce(ok());
    const { client } = setup(fetchImpl);

    await client.getJson("https://x.test/a");

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("the count of the calls (SAG-26)", () => {
  const schema = z.object({ id: z.number() });
  const breaker = { retries: 0, failureThreshold: 3, openMs: 30_000 };

  /** A client whose counts are kept in a list, so each test reads what was reported. */
  function counted(
    fetchImpl: typeof fetch,
    options: Partial<Parameters<typeof createHttpClient>[0]> = {},
  ) {
    const calls: ProviderCall[] = [];
    const made = setup(fetchImpl, {
      onCall: (call) => calls.push(call),
      ...options,
    });
    return { ...made, calls };
  }

  it("reports an answer that was read as ok, with the request that was sent and the time", async () => {
    const fetchMock = vi.fn(async () => ok());
    const { client, calls } = counted(fetchMock as unknown as typeof fetch);

    await client.getJson("https://api.test/x");

    expect(calls).toEqual([
      { provider: "demo", outcome: "ok", requests: 1, ms: 0 },
    ]);
  });

  it("counts one call for a call that was retried, with every request it sent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(ok());
    const { client, calls } = counted(fetchMock as unknown as typeof fetch);

    await client.getJson("https://api.test/x");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ outcome: "ok", requests: 3 });
    // The pauses between the tries are part of the time of the call.
    expect(calls[0]?.ms).toBeGreaterThan(0);
  });

  it("sorts a failure by the status the provider answered with", async () => {
    const cases: [number, string, number][] = [
      [404, "http_4xx", 1],
      [401, "http_4xx", 1],
      [429, "http_429", 3],
      [503, "http_5xx", 3],
      [302, "http_other", 1],
    ];
    for (const [code, outcome, requests] of cases) {
      const fetchMock = vi.fn(async () => status(code));
      const { client, calls } = counted(fetchMock as unknown as typeof fetch);

      await failureOf(client.getJson("https://api.test/x"));

      expect(calls, String(code)).toHaveLength(1);
      expect(calls[0], String(code)).toMatchObject({ outcome, requests });
    }
  });

  it("reports a timeout, an answer that is not valid and a broken connection", async () => {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const timeout = counted(hang as unknown as typeof fetch, {
      timeoutMs: 15,
      retries: 0,
    });
    await failureOf(timeout.client.getJson("https://api.test/x"));

    const invalid = counted(
      vi.fn(async () => ok({ name: "no id" })) as unknown as typeof fetch,
    );
    await failureOf(invalid.client.getJson("https://api.test/x", { schema }));

    const broken = counted(
      vi.fn(async () => {
        throw new TypeError("failed");
      }) as unknown as typeof fetch,
      { retries: 0 },
    );
    await failureOf(broken.client.getJson("https://api.test/x"));

    expect(timeout.calls[0]).toMatchObject({ outcome: "timeout", requests: 1 });
    expect(invalid.calls[0]).toMatchObject({ outcome: "invalid", requests: 1 });
    expect(broken.calls[0]).toMatchObject({ outcome: "network", requests: 1 });
  });

  it("reports a call that was never sent with no request", async () => {
    const fetchMock = vi.fn(async () => ok());
    const limited = counted(fetchMock as unknown as typeof fetch, {
      ratePerSecond: 1,
      burst: 1,
      maxWaitMs: 100,
    });
    await limited.client.getJson("https://api.test/1");
    await failureOf(limited.client.getJson("https://api.test/2"));

    const failing = vi.fn(async () => status(503));
    const open = counted(failing as unknown as typeof fetch, breaker);
    for (let i = 0; i < 3; i += 1) {
      await failureOf(open.client.getJson("https://api.test/x"));
    }
    await failureOf(open.client.getJson("https://api.test/x"));

    expect(limited.calls.map((c) => [c.outcome, c.requests])).toEqual([
      ["ok", 1],
      ["rate_limited", 0],
    ]);
    expect(open.calls.at(-1)).toMatchObject({
      outcome: "circuit_open",
      requests: 0,
    });
  });

  it("counts a call the caller gave up on as cancelled, with the request that was sent", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const { client, calls } = counted(fetchMock as unknown as typeof fetch);

    await failureOf(
      client.getJson("https://api.test/x", { signal: controller.signal }),
    );

    expect(calls).toEqual([
      { provider: "demo", outcome: "cancelled", requests: 1, ms: 0 },
    ]);
  });

  it("is not affected when the count itself fails", async () => {
    const { client } = setup(
      vi.fn(async () => ok({ a: 1 })) as unknown as typeof fetch,
      {
        onCall: () => {
          throw new Error("the count broke");
        },
      },
    );

    expect(await client.getJson("https://api.test/x")).toEqual({ a: 1 });
  });

  it("goes to the count of the administration when no other is given", async () => {
    takeProviderCalls();
    const { client } = setup(
      vi.fn(async () => ok()) as unknown as typeof fetch,
    );

    await client.getJson("https://api.test/x");

    expect(takeProviderCalls()).toMatchObject([
      { provider: "demo", outcome: "ok", calls: 1, requests: 1 },
    ]);
  });
});

describe("outcomeOf (SAG-26)", () => {
  it("names how a failure ended", () => {
    expect(outcomeOf(new ProviderError("x", "http", 404))).toBe("http_4xx");
    expect(outcomeOf(new ProviderError("x", "http", 429))).toBe("http_429");
    expect(outcomeOf(new ProviderError("x", "http", 500))).toBe("http_5xx");
    expect(outcomeOf(new ProviderError("x", "http", 301))).toBe("http_other");
    expect(outcomeOf(new ProviderError("x", "http"))).toBe("http_other");
    expect(outcomeOf(new ProviderError("x", "timeout"))).toBe("timeout");
    expect(outcomeOf(new ProviderError("x", "circuit_open"))).toBe(
      "circuit_open",
    );
    expect(outcomeOf(new Error("anything else"))).toBe("network");
  });
});

describe("isRefusal (SAG-301)", () => {
  it("is a 4xx about the request itself", () => {
    for (const status of [400, 404, 410, 414, 422]) {
      expect(isRefusal(new ProviderError("x", "http", status))).toBe(true);
    }
  });

  it("is not a 4xx about our key, a ban or a busy provider, nor any other failure", () => {
    for (const status of [401, 403, 408, 425, 429, 500, 503, 301]) {
      expect(isRefusal(new ProviderError("x", "http", status))).toBe(false);
    }
    expect(isRefusal(new ProviderError("x", "http"))).toBe(false);
    expect(isRefusal(new ProviderError("x", "timeout"))).toBe(false);
    expect(isRefusal(new ProviderError("x", "invalid"))).toBe(false);
    expect(isRefusal(new ProviderError("x", "circuit_open"))).toBe(false);
    expect(isRefusal(new Error("down"))).toBe(false);
  });
});
