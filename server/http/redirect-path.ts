// A stand-in for this site: only whether the value leaves it matters, not its real name.
const siteOrigin = "https://site.invalid";

/**
 * Only a path on this site. Anything else (//host, \host, a full URL) falls back to home.
 *
 * Browsers drop tabs and new lines when they read an address, so "/", a tab and "/host" would
 * point to another site: any space or control character is refused.
 *
 * The answer is the path as the URL parser writes it, so letters outside ASCII come back
 * percent-encoded: `Headers` throws on them, and on a new line or a NUL, when the value
 * becomes a `Location`.
 */
export function safeRedirectPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || /[\s\p{Cc}]/u.test(value)) return "/";
  // The URL parser, the one a browser uses, says whether the value stays on this site.
  if (!URL.canParse(value, siteOrigin)) return "/";
  const url = new URL(value, siteOrigin);
  if (url.origin !== siteOrigin) return "/";

  const path = url.pathname + url.search + url.hash;
  // "/.//host" stays on this site, but written without its dot it would name another one.
  return path.startsWith("//") ? "/" : path;
}
