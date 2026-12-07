import { createHttpClient, ProviderError, type HttpClient } from "../http";
import { parseSeries, type MangaupdatesSeries } from "./map";

const baseUrl = "https://api.mangaupdates.com/v1";

// MangaUpdates asks for "reasonable spacing between requests" and caching, and publishes no number
// (read 2026-12-07): its staff said reads are not limited beyond its protection against floods, which
// answers 429. One call a second, from a job that asks a few series every six hours.
const requestsPerSecond = 1;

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
      timeoutMs: 10_000,
      // A 5xx may be a blip; a 429 is never insisted on: its staff banned apps that asked too often.
      // No retry: a failed series waits a day, and each retry would be a subrequest more of the
      // second Cron Trigger (SAG-327).
      retries: 0,
      stopOnStatus: [429],
      stopMs: 5 * 60_000,
      ...overrides,
    }),
  );
}

/** One client per Worker instance, so its circuit breaker keeps its state between runs. */
export function getMangaupdatesClient(): MangaupdatesClient {
  cached ??= createMangaupdatesClientWithDefaults();
  return cached;
}
