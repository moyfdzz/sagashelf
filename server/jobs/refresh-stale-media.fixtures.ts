import { createTmdbProviderWithToken } from "../providers/tmdb";

/**
 * The TMDB client of the tests of the refresh: no retries, so a failure is quick, and a clock of its
 * own that a pause moves forward, so its limit of requests a second holds as it would in real time,
 * with no real wait (a full batch of 100 titles asks faster than 30 a second, SAG-332).
 */
export const refreshTmdb = () => {
  let clock = 0;
  return createTmdbProviderWithToken("demo-token", {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    retries: 0,
  });
};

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
