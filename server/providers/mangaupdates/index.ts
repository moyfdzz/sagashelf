import { createHttpClient, ProviderError, type HttpClient } from "../http";
import { parseSeries, type MangaupdatesSeries } from "./map";

const baseUrl = "https://api.mangaupdates.com/v1";

// MangaUpdates asks for "reasonable spacing between requests" and caching, and publishes no number
// (read 2026-12-07): its staff said reads are not limited beyond its protection against floods, which
// answers 429. One call a second, from a job that asks a few series every six hours.
const requestsPerSecond = 1;

const attemptTimeoutMs = 10_000;
const retries = 1;

/**
 * The longest one call can take: each try, the pause before the retry and the waits for a place.
 * A caller's own timeout must be at least this (SAG-339): one that cuts the retry short is read as
 * a cancel, not a failure, so a provider that hangs would never open the circuit.
 */
export const mangaupdatesCallMs = (retries + 1) * attemptTimeoutMs + 3_000;

export type MangaupdatesClient = {
  /** The volumes of a series, or null when MangaUpdates does not know it (a 404). */
  getSeries(
    id: number,
    options?: { signal?: AbortSignal },
  ): Promise<MangaupdatesSeries | null>;
};

function createMangaupdatesClient(http: HttpClient): MangaupdatesClient {
  return {
    async getSeries(id, { signal } = {}) {
      // The id goes into the address, so it is checked to be a plain number first.
      if (!Number.isSafeInteger(id) || id < 1) return null;
      try {
        const series = parseSeries(
          await http.getJson<unknown>(`${baseUrl}/series/${id}`, { signal }),
        );
        if (!series) {
          throw new ProviderError("mangaupdates", "invalid");
        }
        return series;
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return null;
        throw error;
      }
    },
  };
}

let cached: MangaupdatesClient | null = null;

/** The client with its rate and the statuses that must stop it. No key is needed. */
export function createMangaupdatesClientWithDefaults(
  overrides: Partial<Parameters<typeof createHttpClient>[0]> = {},
): MangaupdatesClient {
  return createMangaupdatesClient(
    createHttpClient({
      provider: "mangaupdates",
      headers: { Accept: "application/json" },
      ratePerSecond: requestsPerSecond,
      timeoutMs: attemptTimeoutMs,
      // A 5xx or a timeout may be a blip, so it is tried once more (SAG-339; with no retry it waited a
      // day, to save a subrequest of Workers Free). A 429 is never insisted on: its staff banned apps
      // that asked too often, so `stopOnStatus` opens the circuit at once, with no retry.
      retries,
      stopOnStatus: [429],
      stopMs: 5 * 60_000,
      // It answered the Worker 403 while the same call worked elsewhere (SAG-349): the log of the
      // job says what came with a refusal. No key is sent, so the answer cannot repeat one.
      readRefusals: true,
      ...overrides,
    }),
  );
}

/** One client per Worker instance, so its circuit breaker keeps its state between runs. */
export function getMangaupdatesClient(): MangaupdatesClient {
  cached ??= createMangaupdatesClientWithDefaults();
  return cached;
}
