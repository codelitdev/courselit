import { describe, expect, it } from "bun:test";
import { spaceFollowRequest, withFollowedFlag } from "./space-follow";

describe("spaceFollowRequest", () => {
  it("puts to follow and deletes to unfollow the same space", () => {
    expect(spaceFollowRequest("spc/1", true)).toEqual({
      path: "/api/v1/learner/spaces/spc%2F1/follow",
      method: "PUT",
    });
    expect(spaceFollowRequest("spc/1", false)).toEqual({
      path: "/api/v1/learner/spaces/spc%2F1/follow",
      method: "DELETE",
    });
  });
});

describe("withFollowedFlag", () => {
  it("marks only the given space, leaving the list untouched", () => {
    const spaces = [
      { id: "a", followed: false },
      { id: "b", followed: true },
    ];
    expect(withFollowedFlag(spaces, "a", true)).toEqual([
      { id: "a", followed: true },
      { id: "b", followed: true },
    ]);
    expect(withFollowedFlag(spaces, "b", false)).toEqual([
      { id: "a", followed: false },
      { id: "b", followed: false },
    ]);
    expect(spaces[0]!.followed).toBe(false);
  });

  it("rolls back by setting the previous value again", () => {
    const optimistic = withFollowedFlag([{ id: "a", followed: false }], "a", true);
    expect(withFollowedFlag(optimistic, "a", false)).toEqual([{ id: "a", followed: false }]);
  });
});
