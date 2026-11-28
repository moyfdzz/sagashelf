import type { ProfileEntry } from "../db/profile-library";
import { imageSrc } from "../images/sources";
import { isMediaKind, mediaPath } from "./slug";

/**
 * A title of a profile as a page draws it: where it links to and its poster. A title a person made
 * for themselves (`custom`) has no page, so it is text with no link (SAG-19, SAG-237).
 */
export function posterCard(entry: ProfileEntry) {
  return {
    href: isMediaKind(entry.type)
      ? mediaPath(entry.type, entry.title, entry.mediaId)
      : null,
    title: entry.title,
    year: entry.year,
    score: entry.score,
    poster: imageSrc(entry.imageUrl, "w185"),
  };
}
