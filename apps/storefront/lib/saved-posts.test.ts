import { describe, expect, it } from "bun:test";
import {
  savePostRequest,
  savedPostsPath,
  withSavedFlag,
  withoutPost,
} from "./saved-posts";

describe("savedPostsPath", () => {
  it("asks for a page, with the cursor when there is one", () => {
    expect(savedPostsPath({ limit: 20 })).toBe("/api/v1/learner/saved-posts?limit=20");
    expect(savedPostsPath({ limit: 20, cursor: "a b" })).toBe(
      "/api/v1/learner/saved-posts?limit=20&cursor=a+b",
    );
  });
});

describe("savePostRequest", () => {
  it("puts to save and deletes to unsave the same post", () => {
    expect(savePostRequest("pst/1", true)).toEqual({
      path: "/api/v1/learner/community-posts/pst%2F1/save",
      method: "PUT",
    });
    expect(savePostRequest("pst_1", false).method).toBe("DELETE");
  });
});

describe("saved list updates", () => {
  const posts = [
    { id: "a", saved: false },
    { id: "b", saved: true },
  ];

  it("flips only the named post", () => {
    expect(withSavedFlag(posts, "a", true)).toEqual([
      { id: "a", saved: true },
      { id: "b", saved: true },
    ]);
    expect(posts[0]!.saved).toBe(false);
  });

  it("drops an unsaved post from the list", () => {
    expect(withoutPost(posts, "b")).toEqual([{ id: "a", saved: false }]);
  });
});
