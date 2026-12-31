import { libraryStatuses, libraryTypes } from "../library/values";

/**
 * The pages the tracker can name (SAG-358). The tracker sends the page a path is and never the path
 * itself (`pageOf` in `app/lib/tracker.ts`): `/u/:username`, `/media/anime/:slug`, `/:splat`. So the
 * collector knows every value a real page sends, and an event with any other path was not made by
 * the tracker and is not kept.
 *
 * Each page is written as `app/routes.ts` writes it. `app/routes/analytics-pages.test.ts` fails when
 * a route with a view is missing here, when one here no longer exists, and when `pageOf` names a
 * page this does not take, so a new route cannot be forgotten.
 */

/** The public pages: also at `/es/...` (ADR-075). The first one is the home. */
const publicPages = [
  "",
  "privacy",
  "terms",
  "community",
  "credits",
  "media/:type/:slug",
  "trending",
  "sagas",
  "sagas/:slug",
] as const;

const otherPages = [
  "sign-in/*",
  "sign-up/*",
  "search",
  "sign-out",
  "contact",
  "account-restricted",
  "account-incomplete",
  "u/:username",
  "u/:username/report",
  "sagas/:slug/suggest",
  "reviews/:reviewId/report",
  "u/:username/lists/:id",
  "u/:username/:kind",
  "u/:username/library/:status",
  "social",
  "library",
  "notifications",
  "stats",
  "recommendations",
  "admin/stats",
  "admin/stats/traffic",
  "admin/stats/favorites",
  "admin/stats/content",
  "admin/stats/webhooks",
  "admin/stats/providers",
  "admin/moderation",
  "admin/moderation/titles",
  "admin/moderation/sagas",
  "admin/messages",
  "admin/sagas",
  "admin/sagas/:id",
  "library/favorites/order",
  "library/custom",
  "library/custom/new",
  "library/custom/:mediaId",
  "library/:mediaId",
  "library/:mediaId/review",
  "lists",
  "lists/new",
  "lists/:id",
  "settings/profile",
  "settings/notifications",
  "settings/people",
  "settings/content",
  "settings/import",
  "settings/import-reviews",
  "*",
] as const;

/** Every page with a view, and whether it also lives under `/es`. Read by the test of the routes. */
export const trackedPages: readonly { path: string; public: boolean }[] = [
  ...publicPages.map((path) => ({ path, public: true })),
  ...otherPages.map((path) => ({ path, public: false })),
];

/**
 * The parameters the tracker leaves as they are when their value is one of a short list we wrote
 * (`keptValues` of the tracker): `/media/anime/:slug`, `/u/:username/followers`.
 */
const keptValues: Readonly<Record<string, readonly string[]>> = {
  type: libraryTypes,
  kind: ["followers", "following", "friends"],
  status: libraryStatuses,
};

const segmentsOf = (page: string) => (page === "" ? [] : page.split("/"));

const publicPatterns = publicPages.map(segmentsOf);
const allPatterns = [...publicPatterns, ...otherPages.map(segmentsOf)];

/** Whether the segments of a sent path are this page: a parameter by its name or by a kept value. */
function isPage(pattern: readonly string[], sent: readonly string[]): boolean {
  const open = pattern.at(-1) === "*";
  const fixed = open ? pattern.slice(0, -1) : pattern;
  // What follows the fixed part of an open page is sent as one `:splat`, or is not there.
  const rest = sent.slice(fixed.length);
  const restFits = open
    ? rest.length === 0 || (rest.length === 1 && rest[0] === ":splat")
    : rest.length === 0;
  if (!restFits || sent.length < fixed.length) return false;

  return fixed.every((part, i) => {
    const value = sent[i] ?? "";
    // The router matches a word of an address in any case (`/Privacy` opens the page), and the
    // tracker sends it as it was typed.
    if (!part.startsWith(":")) return value.toLowerCase() === part;
    return value === part || !!keptValues[part.slice(1)]?.includes(value);
  });
}

/** Whether `path` is a page as the tracker names one. */
export function isTrackedPage(path: string): boolean {
  if (!path.startsWith("/")) return false;
  // An address with a slash at the end opens the same page, and the tracker sends it with the slash.
  const trimmed =
    path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  const sent = trimmed === "/" ? [] : trimmed.slice(1).split("/");

  if (allPatterns.some((pattern) => isPage(pattern, sent))) return true;
  return (
    sent[0]?.toLowerCase() === "es" &&
    publicPatterns.some((pattern) => isPage(pattern, sent.slice(1)))
  );
}
