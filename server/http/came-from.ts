import { safeRedirectPath } from "./redirect-path";

/**
 * A form that a page sends with JavaScript is a `fetch`, and its answer is data: the page changes
 * in place. The same form without JavaScript is a document, and the person goes to another page.
 * `Sec-Fetch-Dest` says which, and only the first is `empty`.
 */
export const asksForData = (request: Request): boolean =>
  request.headers.get("Sec-Fetch-Dest") === "empty";

/**
 * The page the form was sent from, when it is on this site, to bring the person back to it.
 * Otherwise `fallback`, a path of a real page: the address of a form that only takes a POST
 * answers a GET with a 405, so it is never a way back, not even as the `Referer` (SAG-291).
 * Always a full address of this site: the fallback goes through `safeRedirectPath` too.
 */
export function cameFrom(request: Request, fallback: `/${string}`): string {
  const here = new URL(request.url);
  const otherwise = new URL(safeRedirectPath(fallback), here.origin).href;
  const referer = request.headers.get("Referer");
  if (!referer) return otherwise;
  try {
    const from = new URL(referer);
    return from.origin === here.origin && from.pathname !== here.pathname
      ? from.href
      : otherwise;
  } catch {
    return otherwise;
  }
}
