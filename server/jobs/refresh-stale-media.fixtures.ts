import { createTmdbProviderWithToken } from "../providers/tmdb";

/** The TMDB client of the tests of the refresh: no pauses and no retries, so a failure is quick. */
export const refreshTmdb = () =>
  createTmdbProviderWithToken("demo-token", {
    sleep: async () => undefined,
    retries: 0,
  });

/** A row of `findMediaToRefresh` for a TMDB title. */
export const refreshRow = (
  externalId: string,
  mediaId = `media-${externalId}`,
  stale = false,
  expired = false,
) => ({
  mediaId,
  provider: "tmdb",
  externalId,
  stale,
  expired,
});
