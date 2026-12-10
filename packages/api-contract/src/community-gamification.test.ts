import { describe, expect, it } from "bun:test";
import {
  communityChallengeStatus,
  communityStreak,
  dayInTimeZone,
  DEFAULT_COMMUNITY_POINTS,
  leaderboardPeriodStart,
  resolveCommunityPointValues,
} from "./community-gamification.js";

describe("resolveCommunityPointValues", () => {
  it("uses the defaults for anything missing or invalid", () => {
    expect(resolveCommunityPointValues(null)).toEqual({ ...DEFAULT_COMMUNITY_POINTS });
    expect(
      resolveCommunityPointValues({
        post: 10,
        comment: -1,
        pollVote: 1.5,
        eventRsvp: 0,
      }),
    ).toEqual({ ...DEFAULT_COMMUNITY_POINTS, post: 10, eventRsvp: 0 });
    expect(resolveCommunityPointValues({ post: 101 }).post).toBe(5);
  });
});

describe("dayInTimeZone", () => {
  it("counts the day in the school's zone, and UTC without one", () => {
    const at = new Date("2026-03-10T23:30:00.000Z");
    expect(dayInTimeZone(at, null)).toBe("2026-03-10");
    expect(dayInTimeZone(at, "Asia/Kolkata")).toBe("2026-03-11");
    expect(dayInTimeZone(at, "America/New_York")).toBe("2026-03-10");
    expect(dayInTimeZone(at, "Not/AZone")).toBe("2026-03-10");
  });
});

describe("leaderboardPeriodStart", () => {
  it("starts the week on Monday and the month on the 1st", () => {
    // 2026-03-11 is a Wednesday.
    expect(leaderboardPeriodStart("week", "2026-03-11")).toBe("2026-03-09");
    expect(leaderboardPeriodStart("week", "2026-03-09")).toBe("2026-03-09");
    expect(leaderboardPeriodStart("week", "2026-03-08")).toBe("2026-03-02");
    expect(leaderboardPeriodStart("month", "2026-03-11")).toBe("2026-03-01");
    expect(leaderboardPeriodStart("all", "2026-03-11")).toBeNull();
  });
});

describe("communityStreak", () => {
  it("counts consecutive days up to today", () => {
    expect(
      communityStreak(["2026-03-08", "2026-03-09", "2026-03-10"], "2026-03-10"),
    ).toEqual({ current: 3, longest: 3, activeToday: true });
  });

  it("keeps yesterday's streak alive until today is over", () => {
    expect(communityStreak(["2026-03-08", "2026-03-09"], "2026-03-10")).toEqual({
      current: 2,
      longest: 2,
      activeToday: false,
    });
  });

  it("breaks after a missed day and remembers the longest run", () => {
    expect(
      communityStreak(
        [
          "2026-03-01",
          "2026-03-02",
          "2026-03-03",
          "2026-03-04",
          "2026-03-07",
          "2026-03-10",
        ],
        "2026-03-10",
      ),
    ).toEqual({ current: 1, longest: 4, activeToday: true });
    expect(communityStreak(["2026-03-07"], "2026-03-10").current).toBe(0);
    expect(communityStreak([], "2026-03-10")).toEqual({
      current: 0,
      longest: 0,
      activeToday: false,
    });
  });

  it("crosses month ends", () => {
    expect(communityStreak(["2026-02-28", "2026-03-01"], "2026-03-01").current).toBe(2);
  });
});

describe("communityChallengeStatus", () => {
  it("is upcoming, active, then ended", () => {
    const challenge = {
      startsAt: "2026-03-10T00:00:00.000Z",
      endsAt: "2026-03-17T00:00:00.000Z",
    };
    expect(communityChallengeStatus(challenge, new Date("2026-03-09T00:00:00Z"))).toBe(
      "upcoming",
    );
    expect(communityChallengeStatus(challenge, new Date("2026-03-10T00:00:00Z"))).toBe(
      "active",
    );
    expect(communityChallengeStatus(challenge, new Date("2026-03-17T00:00:00Z"))).toBe(
      "ended",
    );
  });
});
