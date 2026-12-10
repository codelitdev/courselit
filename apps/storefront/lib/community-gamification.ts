import type {
  learnerCommunityChallengeSchema,
  learnerCommunityGamificationSchema,
  learnerLeaderboardEntrySchema,
  learnerLeaderboardSchema,
} from "@courselit/api-contract";
import {
  COMMUNITY_LEADERBOARD_PERIODS,
  type CommunityLeaderboardPeriod,
} from "@courselit/api-contract/community-gamification";
import type { z } from "zod";

export type LearnerGamification = z.infer<typeof learnerCommunityGamificationSchema>;
export type LearnerLeaderboard = z.infer<typeof learnerLeaderboardSchema>;
export type LeaderboardEntry = z.infer<typeof learnerLeaderboardEntrySchema>;
export type LearnerChallenge = z.infer<typeof learnerCommunityChallengeSchema>;
export type { CommunityLeaderboardPeriod };

/** Where the leaderboard lives in the dashboard. */
export const LEADERBOARD_HREF = "/dashboard/leaderboard";

/** How many members the leaderboard page lists. */
export const LEADERBOARD_PAGE_SIZE = 25;

function communityPath(communityId: string, rest: string): string {
  return `/api/v1/learner/communities/${encodeURIComponent(communityId)}/${rest}`;
}

export function gamificationPath(communityId: string): string {
  return communityPath(communityId, "gamification");
}

export function leaderboardPath(
  communityId: string,
  period: CommunityLeaderboardPeriod,
  limit = LEADERBOARD_PAGE_SIZE,
): string {
  const query = new URLSearchParams({ period, limit: String(limit) });
  return `${communityPath(communityId, "leaderboard")}?${query.toString()}`;
}

/** Joining is a PUT, leaving a DELETE, on the same path. */
export function challengeParticipationRequest(
  communityId: string,
  challengeId: string,
  join: boolean,
): { path: string; method: "PUT" | "DELETE" } {
  return {
    path: communityPath(
      communityId,
      `challenges/${encodeURIComponent(challengeId)}/participation`,
    ),
    method: join ? "PUT" : "DELETE",
  };
}

export function isLeaderboardPeriod(
  value: string,
): value is CommunityLeaderboardPeriod {
  return (COMMUNITY_LEADERBOARD_PERIODS as readonly string[]).includes(value);
}

/** Progress toward a challenge's goal, never past it. */
export function challengeProgress(
  challenge: Pick<LearnerChallenge, "progress" | "goalCount" | "completedAt">,
): {
  done: number;
  total: number;
  complete: boolean;
} {
  return {
    done: Math.min(challenge.progress, challenge.goalCount),
    total: challenge.goalCount,
    complete: Boolean(challenge.completedAt),
  };
}

/** The list with one challenge replaced by its updated copy. */
export function withChallenge(
  challenges: readonly LearnerChallenge[],
  updated: LearnerChallenge,
): LearnerChallenge[] {
  return challenges.map((challenge) =>
    challenge.id === updated.id ? updated : challenge,
  );
}

/** Whether this update completed the challenge, so its bonus points just landed. */
export function justCompleted(
  challenges: readonly Pick<LearnerChallenge, "id" | "completedAt">[],
  updated: Pick<LearnerChallenge, "id" | "completedAt">,
): boolean {
  const before = challenges.find((challenge) => challenge.id === updated.id);
  return Boolean(updated.completedAt) && !before?.completedAt;
}

/** Whether a member can still join or leave: not once it ended or they completed it. */
export function canChangeParticipation(
  challenge: Pick<LearnerChallenge, "status" | "completedAt">,
): boolean {
  return challenge.status !== "ended" && !challenge.completedAt;
}

/**
 * What the one-line progress summary on small screens shows: this week's
 * points and rank. Null when there is nothing to show (gamification off or
 * not loaded).
 */
export function gamificationSummaryLine(
  summary: Pick<LearnerGamification, "enabled" | "points" | "weekRank"> | null,
): { points: number; rank: number | null } | null {
  if (!summary?.enabled) return null;
  return { points: summary.points.week, rank: summary.weekRank };
}
