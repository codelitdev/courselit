/**
 * The learner feed's orders, shared by the API and the learner site. Plain
 * values only, so client components can import them.
 */

/**
 * - `activity`: posts with the latest new post or comment first (the default).
 * - `newest`: the newest posts first.
 * - `top`: the most reactions and comments first, among posts from `period`.
 */
export const COMMUNITY_FEED_SORTS = ["activity", "newest", "top"] as const;
export type CommunityFeedSort = (typeof COMMUNITY_FEED_SORTS)[number];
export const DEFAULT_COMMUNITY_FEED_SORT: CommunityFeedSort = "activity";

/** How far back the `top` order looks for posts. */
export const COMMUNITY_FEED_TOP_PERIODS = ["week", "month", "all"] as const;
export type CommunityFeedTopPeriod = (typeof COMMUNITY_FEED_TOP_PERIODS)[number];
export const DEFAULT_COMMUNITY_FEED_TOP_PERIOD: CommunityFeedTopPeriod = "week";

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_DAYS: Record<Exclude<CommunityFeedTopPeriod, "all">, number> = {
  week: 7,
  month: 30,
};

/** The earliest post a `top` period counts, or null for all time. */
export function communityFeedTopSince(
  period: CommunityFeedTopPeriod,
  now: Date,
): Date | null {
  if (period === "all") return null;
  return new Date(now.getTime() - PERIOD_DAYS[period] * DAY_MS);
}

export function isCommunityFeedSort(value: unknown): value is CommunityFeedSort {
  return (COMMUNITY_FEED_SORTS as readonly unknown[]).includes(value);
}

export function isCommunityFeedTopPeriod(
  value: unknown,
): value is CommunityFeedTopPeriod {
  return (COMMUNITY_FEED_TOP_PERIODS as readonly unknown[]).includes(value);
}
