export const apexHost = "sagashelf.app";

/**
 * Only the apex domain may be indexed. Staging, the previews and the `workers.dev` address of
 * production serve the same pages from another host, so they ask search engines to stay out
 * (SAG-268, ADR-065). `www` answers a redirect and needs nothing.
 */
export function isIndexableHost(requestUrl: string): boolean {
  return new URL(requestUrl).hostname === apexHost;
}

/** `www.` is the same site as the apex domain: send visitors, and search engines, to one address. */
export function apexRedirectUrl(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.hostname !== `www.${apexHost}`) return null;
  return `https://${apexHost}${url.pathname}${url.search}`;
}
