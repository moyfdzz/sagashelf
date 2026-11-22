/**
 * The notices about follows in the inbox (SAG-160, ADR-060). Both name another person, so the
 * payload stores only that person's id (`actorId`): the username is read when the inbox is drawn,
 * which keeps a rename from breaking the link, and `readableByOwner` hides the notice when that
 * person is erased, blocked either way, hidden (Total privacy) or banned. Never sent to Discord.
 */

/** Somebody started following a person with a Public profile. */
export const followCreatedType = "follow.created";

/** The owner of a Private profile accepted the request of the person who gets this. */
export const followAcceptedType = "follow.accepted";

export const followNoticeTypes = [followCreatedType, followAcceptedType];

/** The payload of a follow notice without the id of the other person, for the data export. */
export function withoutActor(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => key !== "actorId"),
  );
}

export type FollowNotice =
  | { kind: "created"; username: string }
  | { kind: "accepted"; username: string; followedBack: boolean };

/**
 * What a follow notice says, from its type, its payload and the username of the other person as
 * the inbox read it, or null when it is not one or that person could not be read.
 */
export function followNotice(
  type: string,
  payload: Record<string, unknown>,
  actorUsername: string | null,
): FollowNotice | null {
  if (!actorUsername) return null;
  if (type === followCreatedType) {
    return { kind: "created", username: actorUsername };
  }
  if (type === followAcceptedType) {
    return {
      kind: "accepted",
      username: actorUsername,
      followedBack: payload.followedBack === true,
    };
  }
  return null;
}
