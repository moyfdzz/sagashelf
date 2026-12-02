import { isMediaKind, mediaPath } from "../media/slug";
import type { Locale } from "../providers/types";

/**
 * The notice of the likes on one event of a person (SAG-271, ADR-061). One row per event, written
 * by the like itself (`setLike`) with the key `like:<event id>`. Its payload holds the id of the
 * event and `likerIds`, the people who already notified: a person in that list never moves the
 * notice again, so taking a like back and giving it again tells nobody twice. Names and the count
 * are read when the inbox is drawn, from the likes that exist then (`readableByOwner` hides the
 * row when no like may be shown). Never sent to Discord, and there is no switch (always on).
 */
export const likeReceivedType = "like.received";

/** The kinds of event a like notice speaks of; `restarted` is a `started` event with `rewatch`. */
export const likedKinds = [
  "started",
  "restarted",
  "progressed",
  "completed",
  "dropped",
  "rated",
  "reviewed",
] as const;

export type LikedKind = (typeof likedKinds)[number];

/** What the inbox read about the event of a like notice, next to the row (`listNotifications`). */
export type LikeFacts = {
  eventType: string;
  eventPayload: Record<string, unknown>;
  mediaId: string;
  mediaType: string;
  mediaTitle: string;
  /** The likes that may be shown to the owner, named or not. */
  count: number;
  /** The newest of them that may be named, or null when none may (Total privacy). */
  username: string | null;
};

export type LikeNotice = {
  kind: LikedKind;
  title: string;
  /** Null when nobody may be named: the notice then gives the count alone. */
  username: string | null;
  /** The likes besides the one named, or all of them when nobody is named. */
  others: number;
  href: string;
};

/** The payload of a like notice without the ids of the people who liked, for the data export. */
export function withoutLikers(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => key !== "likerIds"),
  );
}

function kindOf(facts: LikeFacts): LikedKind | null {
  if (facts.eventType === "started") {
    return facts.eventPayload.rewatch === true ? "restarted" : "started";
  }
  const kind = likedKinds.find((one) => one === facts.eventType);
  return kind ?? null;
}

/**
 * What a like notice says, or null when it is not one, its event is of a kind the feed does not
 * show, its title has no page of its own, or no like may be shown. A review links to the reviews
 * of the title page; any other event to the title page.
 */
export function likeNotice(
  type: string,
  facts: LikeFacts | null,
  locale: Locale,
): LikeNotice | null {
  if (type !== likeReceivedType || !facts || facts.count < 1) return null;
  const kind = kindOf(facts);
  if (!kind || !isMediaKind(facts.mediaType)) return null;
  const page = mediaPath(
    facts.mediaType,
    facts.mediaTitle,
    facts.mediaId,
    locale,
  );
  const username = facts.username || null;
  return {
    kind,
    title: facts.mediaTitle,
    username,
    others: username ? facts.count - 1 : facts.count,
    href: kind === "reviewed" ? `${page}#reviews` : page,
  };
}
