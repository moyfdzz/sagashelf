import {
  formatFeedCursor,
  parseFeedCursor,
  parseFeedTab,
  type FeedCursor,
  type FeedTab,
} from "../db/feed";

/**
 * The address of a page of a tab of the feed (SAG-272). The tab of an address without `?tab=` is
 * `following`, so it is written only for `everyone`; the cursor only when it is not the newest page.
 * The links of `/social` and the way back after a like are both made here, so they cannot disagree.
 */
export function feedPath(tab: FeedTab, before: FeedCursor | null): string {
  const params = new URLSearchParams();
  if (tab === "everyone") params.set("tab", tab);
  if (before) params.set("before", formatFeedCursor(before));
  const query = params.toString();
  return query ? `/social?${query}` : "/social";
}

/**
 * Where a person goes after liking an event without JavaScript (SAG-22): back to the page of the
 * feed they were on. Only `/social` of this site is accepted from the `Referer`, and only the tab
 * and the cursor of the feed are kept from its address (a search is not repeated, so it never
 * spends the limit of searches). Anything else goes to `/social`.
 */
export function socialBackPath(referer: string | null, origin: string): string {
  if (!referer) return "/social";
  try {
    const from = new URL(referer);
    if (from.origin !== origin || from.pathname !== "/social") return "/social";
    return feedPath(
      parseFeedTab(from.searchParams.get("tab")),
      parseFeedCursor(from.searchParams.get("before")),
    );
  } catch {
    return "/social";
  }
}
