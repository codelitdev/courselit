/** Saving community posts to read later (#1050): the requests and list updates. */

/** The saved posts request for one page, newest saved first. */
export function savedPostsPath(options: {
  limit: number;
  cursor?: string | null;
}): string {
  const params = new URLSearchParams({ limit: String(options.limit) });
  if (options.cursor) params.set("cursor", options.cursor);
  return `/api/v1/learner/saved-posts?${params.toString()}`;
}

/** The request that saves a post, or takes it off the saved list. */
export function savePostRequest(
  postId: string,
  save: boolean,
): { path: string; method: "PUT" | "DELETE" } {
  return {
    path: `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/save`,
    method: save ? "PUT" : "DELETE",
  };
}

/** The posts with one marked saved or not. */
export function withSavedFlag<T extends { id: string; saved?: boolean }>(
  posts: readonly T[],
  postId: string,
  saved: boolean,
): T[] {
  return posts.map((post) => (post.id === postId ? { ...post, saved } : post));
}

/** The saved list once a post is taken off it. */
export function withoutPost<T extends { id: string }>(
  posts: readonly T[],
  postId: string,
): T[] {
  return posts.filter((post) => post.id !== postId);
}
