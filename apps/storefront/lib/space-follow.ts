/** Following a space: its posts show up in the member's notifications. */

/** The request that follows a space, or stops following it. */
export function spaceFollowRequest(
  spaceId: string,
  follow: boolean,
): { path: string; method: "PUT" | "DELETE" } {
  return {
    path: `/api/v1/learner/spaces/${encodeURIComponent(spaceId)}/follow`,
    method: follow ? "PUT" : "DELETE",
  };
}

/** The spaces with one marked followed or not. */
export function withFollowedFlag<T extends { id: string; followed?: boolean }>(
  spaces: readonly T[],
  spaceId: string,
  followed: boolean,
): T[] {
  return spaces.map((space) => (space.id === spaceId ? { ...space, followed } : space));
}
