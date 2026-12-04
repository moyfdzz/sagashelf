const apexHost = "sagashelf.app";

/**
 * The one origin that search engines and shared links are given (SAG-236, ADR-074): the canonical
 * address, `og:url`, JSON-LD and the sitemap. Never the host of the request, which may be `www.`,
 * a `workers.dev` preview or `localhost`, and would make one page several pages.
 */
export const publicOrigin = `https://${apexHost}`;

/** The absolute address of a path of the site (it starts with `/`) on the public origin. */
export const absoluteUrl = (path: string): string => `${publicOrigin}${path}`;

/** A `workers.dev` host, also written with the final dot of a full name (`...workers.dev.`). */
const onWorkersDev = (url: URL) =>
  url.hostname.replace(/\.$/, "").endsWith(".workers.dev");

/**
 * Staging and the previews serve the same pages as the apex domain from a `workers.dev` host, so
 * those ask search engines to stay out (SAG-268, ADR-065); production sends such a host to its
 * domain (SAG-210). Any other host may be indexed: the apex, `www` (a redirect to it) and `localhost`,
 * where Lighthouse scores the SEO that production will have.
 */
export function isIndexableHost(requestUrl: string): boolean {
  return !onWorkersDev(new URL(requestUrl));
}

/**
 * Where a request must go instead, or null to answer it here. `www.` is the same site as the apex
 * domain: visitors and search engines are sent to one address. And production answers only on its
 * domain (SAG-210, ADR-011): a `workers.dev` address of the production Worker (the version preview
 * URLs, or `workers_dev` if it were on again) is outside the zone and its rules (`API Burst`, Bot
 * Fight Mode), so it is sent to the domain too. Previews, staging and `localhost` (where the e2e
 * tests serve the production build) are left alone.
 */
export function apexRedirectUrl(
  requestUrl: string,
  appEnv: string | undefined,
): string | null {
  const url = new URL(requestUrl);
  const outsideTheZone = appEnv === "production" && onWorkersDev(url);
  if (url.hostname !== `www.${apexHost}` && !outsideTheZone) return null;
  return absoluteUrl(`${url.pathname}${url.search}`);
}
