import { describe, expect, it } from "bun:test";
import { communitySearchPath, communitySearchResultHref } from "./community-search";

describe("communitySearchPath", () => {
  it("sends the trimmed query, sort and page size", () => {
    expect(
      communitySearchPath({ q: "  shader tips ", sort: "relevance" }, { limit: 20 }),
    ).toBe("/api/v1/learner/feed/search?q=shader+tips&sort=relevance&limit=20");
  });

  it("adds the space, author and cursor when set", () => {
    const path = communitySearchPath(
      { q: '"pixel art" -3d', sort: "newest", spaceId: "spc_1", authorId: "acc_2" },
      { limit: 10, cursor: "abc" },
    );
    const params = new URL(path, "https://school.test").searchParams;
    expect(params.get("q")).toBe('"pixel art" -3d');
    expect(params.get("sort")).toBe("newest");
    expect(params.get("spaceId")).toBe("spc_1");
    expect(params.get("authorId")).toBe("acc_2");
    expect(params.get("cursor")).toBe("abc");
  });

  it("leaves out empty filters", () => {
    const path = communitySearchPath(
      { q: "x", sort: "newest", spaceId: null, authorId: "" },
      { limit: 5, cursor: null },
    );
    expect(path).toBe("/api/v1/learner/feed/search?q=x&sort=newest&limit=5");
  });
});

describe("communitySearchResultHref", () => {
  it("opens the post", () => {
    expect(
      communitySearchResultHref({
        id: "pst_1",
        spaceId: "spc_1",
        match: { commentId: null },
      }),
    ).toBe("/dashboard/s/spc_1/pst_1");
  });

  it("scrolls to the matching comment", () => {
    expect(
      communitySearchResultHref({
        id: "pst_1",
        space: { id: "spc_1" },
        match: { commentId: "cmt_9" },
      }),
    ).toBe("/dashboard/s/spc_1/pst_1#cmt_9");
  });

  it("has nowhere to go without a space", () => {
    expect(
      communitySearchResultHref({ id: "pst_1", match: { commentId: null } }),
    ).toBeNull();
  });
});
