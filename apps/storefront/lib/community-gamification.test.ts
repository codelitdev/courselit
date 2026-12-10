import { describe, expect, it } from "bun:test";
import {
  canChangeParticipation,
  challengeParticipationRequest,
  challengeProgress,
  gamificationPath,
  gamificationSummaryLine,
  isLeaderboardPeriod,
  type LearnerChallenge,
  leaderboardPath,
  withChallenge,
  justCompleted,
} from "./community-gamification";

const challenge: LearnerChallenge = {
  id: "chl_1",
  title: "Share wins",
  description: "",
  startsAt: "2026-03-09T00:00:00.000Z",
  endsAt: "2026-03-16T00:00:00.000Z",
  goal: "posts",
  goalCount: 3,
  spaceId: null,
  spaceName: null,
  bonusPoints: 10,
  status: "active",
  participants: 2,
  joined: false,
  progress: 1,
  completedAt: null,
};

describe("community gamification paths", () => {
  it("builds the learner API paths", () => {
    expect(gamificationPath("com 1")).toBe(
      "/api/v1/learner/communities/com%201/gamification",
    );
    expect(leaderboardPath("com_1", "month", 10)).toBe(
      "/api/v1/learner/communities/com_1/leaderboard?period=month&limit=10",
    );
    expect(challengeParticipationRequest("com_1", "chl_1", true)).toEqual({
      path: "/api/v1/learner/communities/com_1/challenges/chl_1/participation",
      method: "PUT",
    });
    expect(challengeParticipationRequest("com_1", "chl_1", false).method).toBe(
      "DELETE",
    );
  });

  it("knows the leaderboard periods", () => {
    expect(isLeaderboardPeriod("week")).toBe(true);
    expect(isLeaderboardPeriod("year")).toBe(false);
  });
});

describe("challenges", () => {
  it("caps progress at the goal", () => {
    expect(challengeProgress(challenge)).toEqual({
      done: 1,
      total: 3,
      complete: false,
    });
    expect(
      challengeProgress({
        ...challenge,
        progress: 5,
        completedAt: "2026-03-10T00:00:00Z",
      }),
    ).toEqual({ done: 3, total: 3, complete: true });
  });

  it("replaces an updated challenge and locks ended or completed ones", () => {
    const other = { ...challenge, id: "chl_2" };
    expect(withChallenge([challenge, other], { ...challenge, joined: true })).toEqual([
      { ...challenge, joined: true },
      other,
    ]);
    expect(canChangeParticipation(challenge)).toBe(true);
    expect(canChangeParticipation({ ...challenge, status: "ended" })).toBe(false);
    expect(canChangeParticipation({ ...challenge, completedAt: "2026-03-10" })).toBe(
      false,
    );
  });
});

describe("justCompleted", () => {
  const open = { id: "chl_1", completedAt: null };
  it("is true when the update completes a challenge that wasn't complete", () => {
    expect(justCompleted([open], { id: "chl_1", completedAt: "2026-03-10T00:00:00Z" })).toBe(true);
  });
  it("is false when it was already complete, or still isn't", () => {
    const done = { id: "chl_1", completedAt: "2026-03-09T00:00:00Z" };
    expect(justCompleted([done], { ...done })).toBe(false);
    expect(justCompleted([open], { ...open })).toBe(false);
  });
});

describe("gamificationSummaryLine", () => {
  const summary = { enabled: true, points: { week: 12, month: 40, allTime: 90 }, weekRank: 3 };

  it("shows this week's points and rank", () => {
    expect(gamificationSummaryLine(summary)).toEqual({ points: 12, rank: 3 });
  });

  it("keeps the points when the member has no rank yet", () => {
    expect(gamificationSummaryLine({ ...summary, weekRank: null })).toEqual({
      points: 12,
      rank: null,
    });
  });

  it("is null while gamification is off or not loaded", () => {
    expect(gamificationSummaryLine({ ...summary, enabled: false })).toBeNull();
    expect(gamificationSummaryLine(null)).toBeNull();
  });
});
