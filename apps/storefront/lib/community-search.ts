/** What a learner searches the community for, and how. */
export type CommunitySearchFilters = {
  q: string;
  spaceId?: string | null;
  authorId?: string | null;
  sort: "relevance" | "newest";
};

/** The learner search request for one page of results. */
export function communitySearchPath(
  filters: CommunitySearchFilters,
  options: { limit: number; cursor?: string | null },
): string {
  const params = new URLSearchParams({
    q: filters.q.trim(),
    sort: filters.sort,
    limit: String(options.limit),
  });
  if (filters.spaceId) params.set("spaceId", filters.spaceId);
  if (filters.authorId) params.set("authorId", filters.authorId);
  if (options.cursor) params.set("cursor", options.cursor);
  return `/api/v1/learner/feed/search?${params.toString()}`;
}

/** Where a result opens: its post, scrolled to the matching comment if any. */
export function communitySearchResultHref(result: {
  id: string;
  spaceId?: string | null;
  space?: { id: string } | null;
  match: { commentId: string | null };
}): string | null {
  const spaceId = result.spaceId ?? result.space?.id;
  if (!spaceId) return null;
  const path = `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(result.id)}`;
  return result.match.commentId
    ? `${path}#${encodeURIComponent(result.match.commentId)}`
    : path;
}
