import { env, waitUntil } from "cloudflare:workers";

import {
  clerkKeysFromEnv,
  webhookSecretFromEnv,
  type ClerkKeys,
} from "./auth/clerk-options";
import { parseEnv, type AppEnv } from "./env";
import { sentryDsn } from "./errors/sentry";
import type { ModerationKeys } from "./moderation/sightengine";
import type { PictureStore } from "./pictures/store";
import { buildBookFallback, buildProviders } from "./providers/registry";
import { getMangaupdatesClient } from "./providers/mangaupdates";
import { getTvmazeClient } from "./providers/tvmaze";
import { getWikidataClient } from "./providers/wikidata";
import { createSearchCache } from "./search/cache";

/** The Workers Rate Limiting binding for write endpoints (see `ratelimits` in wrangler.jsonc). */
export function getWriteLimiter() {
  // Previews do not inherit bindings; a missing one must be loud in the logs.
  if (!env.WRITE_LIMITER) {
    throw new Error("The WRITE_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.WRITE_LIMITER;
}

/** The Workers Rate Limiting binding for the search (see `ratelimits` in wrangler.jsonc). */
export function getSearchLimiter() {
  if (!env.SEARCH_LIMITER) {
    throw new Error("The SEARCH_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.SEARCH_LIMITER;
}

/** The Workers Rate Limiting binding for the image proxy (see `ratelimits` in wrangler.jsonc). */
export function getImageLimiter() {
  if (!env.IMAGE_LIMITER) {
    throw new Error("The IMAGE_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.IMAGE_LIMITER;
}

/** The Workers Rate Limiting binding for saving a title by opening it (see `ratelimits` in wrangler.jsonc). */
export function getOpenLimiter() {
  if (!env.OPEN_LIMITER) {
    throw new Error("The OPEN_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.OPEN_LIMITER;
}

/** The Workers Rate Limiting binding for the analytics collector (see `ratelimits` in wrangler.jsonc). */
export function getCollectLimiter() {
  if (!env.COLLECT_LIMITER) {
    throw new Error("The COLLECT_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.COLLECT_LIMITER;
}

/** The Workers Rate Limiting binding for the reports of errors of the pages (see `ratelimits` in wrangler.jsonc). */
export function getErrorsLimiter() {
  if (!env.ERRORS_LIMITER) {
    throw new Error("The ERRORS_LIMITER binding is missing in wrangler.jsonc");
  }
  return env.ERRORS_LIMITER;
}

/** The Workers Cache API, or null when the runtime has none (it may not run on every host). */
function defaultCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

/** Where the image proxy keeps the images it served, for a day. */
export function getImageCache() {
  return defaultCache();
}

/** Where the worldwide trending list keeps its copy, for an hour (SAG-23, ADR-051). */
export function getTrendingCache() {
  return defaultCache();
}

/**
 * Where the public pages keep what a visitor's page read from the database (SAG-355, ADR-091).
 */
export function getPageCache() {
  return defaultCache();
}

/**
 * The search cache on the Workers Cache API, or one that keeps nothing when the runtime has no
 * `caches` (the Cache API may not run on every host, so the search must work without it).
 */
export function getSearchCache() {
  return createSearchCache(defaultCache());
}

/** Lets the Worker finish this work after the response has been sent. */
export function runInBackground(work: Promise<unknown>): void {
  waitUntil(work);
}

/** The only way app code reads environment variables. */
function getEnv(): AppEnv {
  return parseEnv(env as unknown as Record<string, unknown>);
}

let databaseUsed = false;

/**
 * Whether this Worker instance has opened the database since the calls to the providers were last
 * written. The count of those calls is written only after a request that used the database, so it
 * never wakes the paused compute of Neon on its own (ADR-012, ADR-052); a request that only called a
 * provider leaves its count in memory for the next one.
 */
export const wasDatabaseUsed = (): boolean => databaseUsed;

/** Starts again from "not used", when the count of the calls is written. */
export function clearDatabaseUsed(): void {
  databaseUsed = false;
}

/**
 * The database for this request. Fails by name, never by value, when the secret is not set.
 * The client loads on first use, so pages that do not read data do not pay for it at startup.
 */
export async function getDb() {
  databaseUsed = true;
  const { DATABASE_URL } = getEnv();
  if (!DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set: add it as a Workers secret (or in .dev.vars for local development)",
    );
  }
  const { createDb } = await import("./db/client");
  return createDb(DATABASE_URL);
}

/** The Clerk keys, or null when this deployment has none. Reads only the Clerk variables. */
export function getClerkKeys(): ClerkKeys | null {
  return clerkKeysFromEnv(env as unknown as Record<string, unknown>);
}

/** The data providers this deployment can use: TMDB with its secret, Open Library and MangaDex when enabled. */
export function getMediaProviders() {
  const { TMDB_READ_ACCESS_TOKEN, OPEN_LIBRARY_ENABLED, MANGADEX_ENABLED } =
    getEnv();
  return buildProviders({
    tmdbReadAccessToken: TMDB_READ_ACCESS_TOKEN,
    openLibraryEnabled: OPEN_LIBRARY_ENABLED === "true",
    mangadexEnabled: MANGADEX_ENABLED === "true",
  });
}

/** Google Books for the book search when Open Library cannot answer, or null without its key. */
export function getBookFallback() {
  return buildBookFallback(getEnv().GOOGLE_BOOKS_API_KEY);
}

/** The Wikidata client, or null when this deployment has not switched it on (WIKIDATA_ENABLED). */
export function getWikidata() {
  return getEnv().WIKIDATA_ENABLED === "true" ? getWikidataClient() : null;
}

/** The TVmaze client, or null when this deployment has not switched it on (TVMAZE_ENABLED). */
export function getTvmaze() {
  return getEnv().TVMAZE_ENABLED === "true" ? getTvmazeClient() : null;
}

/** The MangaUpdates client, or null when this deployment has not switched it on (MANGAUPDATES_ENABLED). */
export function getMangaupdates() {
  return getEnv().MANGAUPDATES_ENABLED === "true"
    ? getMangaupdatesClient()
    : null;
}

/** Whether this deployment lets people connect a Discord webhook and delivers their events (WEBHOOKS_ENABLED). */
export function getWebhooksEnabled(): boolean {
  return getEnv().WEBHOOKS_ENABLED === "true";
}

/** Whether the pages load the tracker of the cookieless analytics (ANALYTICS_ENABLED, SAG-24). */
export function getAnalyticsEnabled(): boolean {
  return getEnv().ANALYTICS_ENABLED === "true";
}

/** Whether this deployment sends its errors to Sentry (a valid SENTRY_DSN, SAG-260, ADR-087). */
export function getErrorReportsEnabled(): boolean {
  return sentryDsn(getEnv().SENTRY_DSN) !== undefined;
}

/** The keys of the moderation service, or null when this deployment has none and takes no pictures. */
export function getModerationKeys(): ModerationKeys | null {
  const { SIGHTENGINE_API_USER, SIGHTENGINE_API_SECRET } = getEnv();
  return SIGHTENGINE_API_USER && SIGHTENGINE_API_SECRET
    ? { apiUser: SIGHTENGINE_API_USER, apiSecret: SIGHTENGINE_API_SECRET }
    : null;
}

/**
 * The bucket of uploaded profile pictures and the origin that serves it (SAG-329, ADR-084), or null
 * when this deployment has no bucket and takes no pictures. The dev server and previews never take
 * one, even with the binding. A local production build (`npm run preview`, the e2e suite) does, with
 * a simulated bucket that the origin of production does not serve, but it takes a picture only with
 * the keys of Sightengine, which `npm run test:e2e:local` moves aside.
 */
export function getPictureStore(): PictureStore | null {
  const { APP_ENV, PICTURES_ORIGIN } = getEnv();
  const bucket = (env as unknown as { PICTURES?: R2Bucket }).PICTURES;
  if (APP_ENV !== "production" && APP_ENV !== "staging") return null;
  return bucket && PICTURES_ORIGIN ? { bucket, origin: PICTURES_ORIGIN } : null;
}

/** The Clerk webhook signing secret, or null when this deployment has none. */
export function getClerkWebhookSecret(): string | null {
  return webhookSecretFromEnv(env as unknown as Record<string, unknown>);
}
