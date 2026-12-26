import {
  type CommunityFeedSort,
  type CommunityFeedTopPeriod,
  DEFAULT_COMMUNITY_FEED_SORT,
  DEFAULT_COMMUNITY_FEED_TOP_PERIOD,
} from "@courselit/api-contract/community-feed";

/** How the learner's feed is ordered, and what counts as new. */
export type LearnerFeedOrder = {
  sort: CommunityFeedSort;
  period: CommunityFeedTopPeriod;
};

export const DEFAULT_LEARNER_FEED_ORDER: LearnerFeedOrder = {
  sort: DEFAULT_COMMUNITY_FEED_SORT,
  period: DEFAULT_COMMUNITY_FEED_TOP_PERIOD,
};

/** The learner feed request for one page. */
export function learnerFeedPath(
  spaceId: string | null,
  order: LearnerFeedOrder,
  options: { limit: number; cursor?: string | null; since?: string | null },
): string {
  const params = new URLSearchParams({ limit: String(options.limit), sort: order.sort });
  if (order.sort === "top") params.set("period", order.period);
  if (options.cursor) params.set("cursor", options.cursor);
  if (spaceId) params.set("spaceId", spaceId);
  if (options.since) params.set("since", options.since);
  return `/api/v1/learner/feed?${params.toString()}`;
}

/** The page of a post, or null when its space isn't known. */
export function learnerPostPath(post: {
  id: string;
  spaceId?: string | null;
  space?: { id: string };
}): string | null {
  const spaceId = post.spaceId ?? post.space?.id;
  if (!spaceId) return null;
  return `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(post.id)}`;
}
