import { describe, expect, it } from "vitest";

import { followNotice, withoutActor } from "./follow-notice";

describe("followNotice (SAG-160)", () => {
  it("reads a follow and an accepted request, with whether the owner followed back", () => {
    expect(followNotice("follow.created", { actorId: "a" }, "ana")).toEqual({
      kind: "created",
      username: "ana",
    });
    expect(
      followNotice("follow.accepted", { followedBack: true }, "ben"),
    ).toEqual({ kind: "accepted", username: "ben", followedBack: true });
  });

  it("reads anything but a true followedBack as not followed back", () => {
    for (const followedBack of [false, "true", 1, undefined]) {
      expect(
        followNotice("follow.accepted", { followedBack }, "ben"),
      ).toMatchObject({ followedBack: false });
    }
  });

  it("is null without the other person's username, and for any other type", () => {
    expect(followNotice("follow.created", {}, null)).toBeNull();
    expect(followNotice("follow.accepted", {}, "")).toBeNull();
    expect(followNotice("episode.aired", {}, "ana")).toBeNull();
  });
});

describe("withoutActor (SAG-160)", () => {
  it("drops only the id of the other person", () => {
    expect(withoutActor({ actorId: "a", followedBack: true })).toEqual({
      followedBack: true,
    });
    expect(withoutActor({ actorId: "a" })).toEqual({});
  });
});
