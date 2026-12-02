export const apexHost = "sagashelf.app";

/**
 * The one origin that search engines and shared links are given (SAG-236, ADR-074): the canonical
 * address, `og:url`, JSON-LD and the sitemap. Never the host of the request, which may be `www.`,
 * a `workers.dev` preview or `localhost`, and would make one page several pages.
 */
export const publicOrigin = `https://${apexHost}`;

/** The absolute address of a path of the site (it starts with `/`) on the public origin. */
export const absoluteUrl = (path: string): string => `${publicOrigin}${path}`;

/**
 * Staging, the previews and the `workers.dev` address of production serve the same pages as the
 * apex domain from a `workers.dev` host, so those ask search engines to stay out (SAG-268,
 * ADR-065). Any other host may be indexed: the apex, `www` (a redirect to it) and `localhost`,
 * where Lighthouse scores the SEO that production will have.
 */
export function isIndexableHost(requestUrl: string): boolean {
  return !new URL(requestUrl).hostname.endsWith(".workers.dev");
}

/** `www.` is the same site as the apex domain: send visitors, and search engines, to one address. */
export function apexRedirectUrl(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.hostname !== `www.${apexHost}`) return null;
  return absoluteUrl(`${url.pathname}${url.search}`);
}
