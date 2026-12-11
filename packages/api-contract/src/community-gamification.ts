/**
 * Community gamification (#993): points for real activity, leaderboards,
 * streaks and time-boxed challenges. Days are counted in the school's time
 * zone (UTC when it has none). Kept free of zod so client components can
 * import it.
 */

/** What earns points, and how many each is worth unless the owner changes it. */
export const DEFAULT_COMMUNITY_POINTS = {
  /** Starting a post. */
  post: 5,
  /** A comment or a reply. */
  comment: 2,
  /** Someone else reacting to the member's post, comment or reply. */
  reactionReceived: 1,
  /** Voting in someone else's poll. */
  pollVote: 1,
  /** Saying "going" to a community event. */
  eventRsvp: 2,
} as const;

export type CommunityPointValues = {
  -readonly [K in keyof typeof DEFAULT_COMMUNITY_POINTS]: number;
};
export type CommunityPointAction = keyof CommunityPointValues;

export const COMMUNITY_POINT_ACTIONS = Object.keys(
  DEFAULT_COMMUNITY_POINTS,
) as CommunityPointAction[];

/** The most one action can be worth. */
export const COMMUNITY_POINTS_MAX = 100;

/**
 * The most points a member can get from reactions to their content in one
 * day, so a few friends can't farm a leaderboard spot.
 */
export const DEFAULT_REACTION_POINTS_DAILY_CAP = 20;
export const REACTION_POINTS_DAILY_CAP_MAX = 1_000;

/** The most bonus points a challenge can award. */
export const CHALLENGE_BONUS_POINTS_MAX = 1_000;
/** The most posts or comments a challenge can ask for. */
export const CHALLENGE_GOAL_MAX = 1_000;
export const CHALLENGE_TITLE_MAX = 120;
export const CHALLENGE_DESCRIPTION_MAX = 2_000;

export const COMMUNITY_LEADERBOARD_PERIODS = ["week", "month", "all"] as const;
export type CommunityLeaderboardPeriod = (typeof COMMUNITY_LEADERBOARD_PERIODS)[number];

/** What a challenge counts. */
export const COMMUNITY_CHALLENGE_GOALS = ["posts", "comments"] as const;
export type CommunityChallengeGoal = (typeof COMMUNITY_CHALLENGE_GOALS)[number];

/** The owner's point values over the defaults; anything missing or invalid falls back. */
export function resolveCommunityPointValues(
  overrides: Partial<Record<string, unknown>> | null | undefined,
): CommunityPointValues {
  const values = { ...DEFAULT_COMMUNITY_POINTS } as CommunityPointValues;
  for (const action of COMMUNITY_POINT_ACTIONS) {
    const value = overrides?.[action];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= COMMUNITY_POINTS_MAX
    )
      values[action] = value;
  }
  return values;
}

/** The calendar day (YYYY-MM-DD) `at` falls on in `timeZone`; UTC when it is missing or unknown. */
export function dayInTimeZone(at: Date, timeZone: string | null | undefined): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  if (timeZone) {
    try {
      return format(timeZone);
    } catch {
      // An unknown zone counts as UTC.
    }
  }
  return at.toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;

/** `day` moved by `days` calendar days. */
export function addCalendarDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * The first day a leaderboard period counts from, given today in the school's
 * time zone: the Monday of this week, the 1st of this month, or null for all
 * time.
 */
export function leaderboardPeriodStart(
  period: CommunityLeaderboardPeriod,
  today: string,
): string | null {
  if (period === "all") return null;
  if (period === "month") return `${today.slice(0, 7)}-01`;
  const sinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addCalendarDays(today, -sinceMonday);
}

export type CommunityStreak = {
  /** Consecutive active days up to today, or up to yesterday while today is still open. */
  current: number;
  /** The longest run among the days given. */
  longest: number;
  /** Whether the member was already active today. */
  activeToday: boolean;
};

/**
 * A member's streak from the days (YYYY-MM-DD, in the school's time zone) they
 * posted, commented or reacted. A streak survives until a whole day passes
 * without activity, so it is still alive in the morning before they post.
 */
export function communityStreak(
  days: Iterable<string>,
  today: string,
): CommunityStreak {
  const active = new Set(days);
  const activeToday = active.has(today);
  let current = 0;
  let cursor = activeToday ? today : addCalendarDays(today, -1);
  while (active.has(cursor)) {
    current += 1;
    cursor = addCalendarDays(cursor, -1);
  }
  let longest = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of [...active].filter((day) => day <= today).sort()) {
    run = previous && addCalendarDays(previous, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  return { current, longest, activeToday };
}

/** Where a challenge stands at `now`. */
export function communityChallengeStatus(
  challenge: { startsAt: string; endsAt: string },
  now: Date,
): "upcoming" | "active" | "ended" {
  const time = now.getTime();
  if (time < Date.parse(challenge.startsAt)) return "upcoming";
  if (time >= Date.parse(challenge.endsAt)) return "ended";
  return "active";
}
