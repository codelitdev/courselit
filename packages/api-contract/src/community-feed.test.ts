import { describe, expect, it } from "bun:test";
import {
  communityFeedTopSince,
  isCommunityFeedSort,
  isCommunityFeedTopPeriod,
} from "./community-feed.js";
import { learnerFeedQuerySchema } from "./index.js";

describe("community feed orders", () => {
  const now = new Date("2026-03-31T12:00:00.000Z");

  it("looks back a week, 30 days, or all time for top posts", () => {
    expect(communityFeedTopSince("week", now)?.toISOString()).toBe(
      "2026-03-24T12:00:00.000Z",
    );
    expect(communityFeedTopSince("month", now)?.toISOString()).toBe(
      "2026-03-01T12:00:00.000Z",
    );
    expect(communityFeedTopSince("all", now)).toBeNull();
  });

  it("recognises the orders and periods", () => {
    expect(isCommunityFeedSort("activity")).toBe(true);
    expect(isCommunityFeedSort("relevance")).toBe(false);
    expect(isCommunityFeedTopPeriod("month")).toBe(true);
    expect(isCommunityFeedTopPeriod("year")).toBe(false);
  });

  it("defaults the feed to latest activity and a week for top", () => {
    expect(learnerFeedQuerySchema.parse({})).toMatchObject({
      sort: "activity",
      period: "week",
      limit: 25,
    });
    expect(learnerFeedQuerySchema.safeParse({ since: "yesterday" }).success).toBe(false);
  });
});
