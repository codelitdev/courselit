import { describe, expect, it } from "bun:test";
import {
  DEFAULT_LEARNER_FEED_ORDER,
  learnerFeedPath,
  learnerPostPath,
} from "./learner-feed";

describe("learnerFeedPath", () => {
  it("asks for latest activity by default and leaves the period out", () => {
    expect(learnerFeedPath(null, DEFAULT_LEARNER_FEED_ORDER, { limit: 20 })).toBe(
      "/api/v1/learner/feed?limit=20&sort=activity",
    );
  });

  it("sends the period with top, plus the page, space and baseline", () => {
    const path = learnerFeedPath(
      "spc_1",
      { sort: "top", period: "month" },
      { limit: 20, cursor: "abc", since: "2026-03-01T00:00:00.000Z" },
    );
    const params = new URL(path, "https://school.test").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      limit: "20",
      sort: "top",
      period: "month",
      cursor: "abc",
      spaceId: "spc_1",
      since: "2026-03-01T00:00:00.000Z",
    });
  });
});

describe("learnerPostPath", () => {
  it("links to the post in its space", () => {
    expect(learnerPostPath({ id: "pst/1", spaceId: "spc_1" })).toBe(
      "/dashboard/s/spc_1/pst%2F1",
    );
    expect(learnerPostPath({ id: "pst_1", space: { id: "spc_2" } })).toBe(
      "/dashboard/s/spc_2/pst_1",
    );
  });

  it("has no link when the space isn't known", () => {
    expect(learnerPostPath({ id: "pst_1", spaceId: null })).toBeNull();
  });
});
