import {
  CHALLENGE_BONUS_POINTS_MAX,
  CHALLENGE_GOAL_MAX,
  COMMUNITY_POINTS_MAX,
  type CommunityChallengeGoal,
  type CommunityPointValues,
  REACTION_POINTS_DAILY_CAP_MAX,
} from "@courselit/api-contract/community-gamification";
import { toLocalInput } from "./coupons";

/** The community's gamification settings, as `GET /communities/:id/gamification` returns them. */
export type CommunityGamificationSettings = {
  communityId: string;
  enabled: boolean;
  points: CommunityPointValues;
  reactionPointsDailyCap: number;
};

/** A challenge as `GET /communities/:id/challenges` lists it. */
export type CommunityChallenge = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  goal: CommunityChallengeGoal;
  goalCount: number;
  spaceId: string | null;
  spaceName: string | null;
  bonusPoints: number;
  status: "upcoming" | "active" | "ended";
  participants: number;
  completions: number;
};

/** What each point value is for, in the order the owner sees them. */
export const POINT_FIELDS: ReadonlyArray<{
  key: keyof CommunityPointValues;
  label: string;
}> = [
  { key: "post", label: "Starting a post" },
  { key: "comment", label: "A comment or reply" },
  { key: "reactionReceived", label: "A reaction from someone else" },
  { key: "pollVote", label: "Voting in someone else's poll" },
  { key: "eventRsvp", label: "Going to a community event" },
];

/** The point values and cap as typed into the form, so a field can be empty mid-edit. */
export type PointsDraft = Record<keyof CommunityPointValues | "cap", string>;

export function pointsDraft(settings: CommunityGamificationSettings): PointsDraft {
  return {
    post: String(settings.points.post),
    comment: String(settings.points.comment),
    reactionReceived: String(settings.points.reactionReceived),
    pollVote: String(settings.points.pollVote),
    eventRsvp: String(settings.points.eventRsvp),
    cap: String(settings.reactionPointsDailyCap),
  };
}

function wholeNumber(value: string, max: number): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const number = Number(trimmed);
  return number <= max ? number : null;
}

/**
 * The PATCH body for the point values, or the problem to show: each value is
 * a whole number from 0 to 100, the daily cap from 0 to 1000.
 */
export function pointsPayload(
  draft: PointsDraft,
):
  | { ok: true; body: { points: CommunityPointValues; reactionPointsDailyCap: number } }
  | { ok: false; error: string } {
  const points = {} as CommunityPointValues;
  for (const field of POINT_FIELDS) {
    const value = wholeNumber(draft[field.key], COMMUNITY_POINTS_MAX);
    if (value === null)
      return {
        ok: false,
        error: `Points must be whole numbers from 0 to ${COMMUNITY_POINTS_MAX}.`,
      };
    points[field.key] = value;
  }
  const cap = wholeNumber(draft.cap, REACTION_POINTS_DAILY_CAP_MAX);
  if (cap === null)
    return {
      ok: false,
      error: `The daily reaction cap must be a whole number from 0 to ${REACTION_POINTS_DAILY_CAP_MAX}.`,
    };
  return { ok: true, body: { points, reactionPointsDailyCap: cap } };
}

export function pointsDirty(
  settings: CommunityGamificationSettings,
  draft: PointsDraft,
): boolean {
  const saved = pointsDraft(settings);
  return (Object.keys(saved) as Array<keyof PointsDraft>).some(
    (key) => saved[key] !== draft[key].trim(),
  );
}

/** The challenge form's fields, as typed. Times are datetime-local values. */
export type ChallengeForm = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  goal: CommunityChallengeGoal;
  goalCount: string;
  /** A space id, or "" for any space. */
  spaceId: string;
  bonusPoints: string;
};

const DAY_MS = 86_400_000;

/** A new challenge: starting now and running a week, three posts in any space. */
export function emptyChallengeForm(now = new Date()): ChallengeForm {
  return {
    title: "",
    description: "",
    startsAt: toLocalInput(now.toISOString()),
    endsAt: toLocalInput(new Date(now.getTime() + 7 * DAY_MS).toISOString()),
    goal: "posts",
    goalCount: "3",
    spaceId: "",
    bonusPoints: "10",
  };
}

export function challengeToForm(challenge: CommunityChallenge): ChallengeForm {
  return {
    title: challenge.title,
    description: challenge.description,
    startsAt: toLocalInput(challenge.startsAt),
    endsAt: toLocalInput(challenge.endsAt),
    goal: challenge.goal,
    goalCount: String(challenge.goalCount),
    spaceId: challenge.spaceId ?? "",
    bonusPoints: String(challenge.bonusPoints),
  };
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

/** The create or update body for a challenge, or the problem to show. */
export function challengeFormToBody(form: ChallengeForm):
  | {
      ok: true;
      body: {
        title: string;
        description: string;
        startsAt: string;
        endsAt: string;
        goal: CommunityChallengeGoal;
        goalCount: number;
        spaceId: string | null;
        bonusPoints: number;
      };
    }
  | { ok: false; error: string } {
  const title = form.title.trim();
  if (!title) return { ok: false, error: "Give the challenge a title." };
  const startsAt = fromLocalInput(form.startsAt);
  const endsAt = fromLocalInput(form.endsAt);
  if (!startsAt || !endsAt)
    return { ok: false, error: "Pick when it starts and ends." };
  if (endsAt <= startsAt) return { ok: false, error: "It has to end after it starts." };
  const goalCount = wholeNumber(form.goalCount, CHALLENGE_GOAL_MAX);
  if (!goalCount)
    return {
      ok: false,
      error: `The goal must be a whole number from 1 to ${CHALLENGE_GOAL_MAX}.`,
    };
  const bonusPoints = wholeNumber(form.bonusPoints || "0", CHALLENGE_BONUS_POINTS_MAX);
  if (bonusPoints === null)
    return {
      ok: false,
      error: `Bonus points must be a whole number from 0 to ${CHALLENGE_BONUS_POINTS_MAX}.`,
    };
  return {
    ok: true,
    body: {
      title,
      description: form.description.trim(),
      startsAt,
      endsAt,
      goal: form.goal,
      goalCount,
      spaceId: form.spaceId || null,
      bonusPoints,
    },
  };
}

/** "3 posts in Wins" or "5 comments in any space". */
export function challengeGoalSummary(
  challenge: Pick<CommunityChallenge, "goal" | "goalCount" | "spaceName">,
): string {
  const noun =
    challenge.goal === "posts"
      ? challenge.goalCount === 1
        ? "post"
        : "posts"
      : challenge.goalCount === 1
        ? "comment"
        : "comments";
  return `${challenge.goalCount} ${noun} in ${challenge.spaceName ?? "any space"}`;
}

export const CHALLENGE_STATUS_LABELS: Record<CommunityChallenge["status"], string> = {
  upcoming: "Upcoming",
  active: "Running",
  ended: "Ended",
};
