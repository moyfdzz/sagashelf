export const apexHost = "sagashelf.app";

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
  return `https://${apexHost}${url.pathname}${url.search}`;
}
