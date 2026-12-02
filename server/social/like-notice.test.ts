import { describe, expect, it } from "vitest";

import { likeNotice, withoutLikers, type LikeFacts } from "./like-notice";

const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e80";

const facts = (overrides: Partial<LikeFacts> = {}): LikeFacts => ({
  eventType: "completed",
  eventPayload: {},
  mediaId,
  mediaType: "anime",
  mediaTitle: "Frieren",
  count: 1,
  username: "ana",
  ...overrides,
});

describe("likeNotice (SAG-271)", () => {
  it("names the liker, counts the others and links to the title page", () => {
    expect(likeNotice("like.received", facts({ count: 3 }), "en")).toEqual({
      kind: "completed",
      title: "Frieren",
      username: "ana",
      others: 2,
      href: `/media/anime/frieren-${mediaId}`,
    });
  });

  it("gives the whole count when nobody may be named", () => {
    for (const username of [null, ""]) {
      expect(
        likeNotice("like.received", facts({ count: 2, username }), "en"),
      ).toMatchObject({ username: null, others: 2 });
    }
  });

  it("links a review to the reviews of the title page", () => {
    expect(
      likeNotice("like.received", facts({ eventType: "reviewed" }), "en"),
    ).toMatchObject({
      kind: "reviewed",
      href: `/media/anime/frieren-${mediaId}#reviews`,
    });
  });

  it("reads a started event with rewatch as restarted, and anything else as started", () => {
    expect(
      likeNotice(
        "like.received",
        facts({ eventType: "started", eventPayload: { rewatch: true } }),
        "en",
      ),
    ).toMatchObject({ kind: "restarted" });
    for (const rewatch of [false, "true", 1, undefined]) {
      expect(
        likeNotice(
          "like.received",
          facts({ eventType: "started", eventPayload: { rewatch } }),
          "en",
        ),
      ).toMatchObject({ kind: "started" });
    }
  });

  it("is null for another type, without facts, with no like, for a kind the feed does not show or a title with no page", () => {
    expect(likeNotice("follow.created", facts(), "en")).toBeNull();
    expect(likeNotice("like.received", null, "en")).toBeNull();
    expect(likeNotice("like.received", facts({ count: 0 }), "en")).toBeNull();
    expect(
      likeNotice("like.received", facts({ eventType: "list_created" }), "en"),
    ).toBeNull();
    expect(
      likeNotice("like.received", facts({ mediaType: "custom" }), "en"),
    ).toBeNull();
  });
});

describe("withoutLikers (SAG-271)", () => {
  it("drops only the ids of the people who liked", () => {
    expect(withoutLikers({ activityId: "e", likerIds: ["a", "b"] })).toEqual({
      activityId: "e",
    });
  });
});
