import { and, eq, inArray, isNull } from "drizzle-orm";
import { pointsForRemovedContent } from "./community-gamification.js";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/** Drop the media links of removed posts and comments, so their uploads can be freed. */
export async function clearCommunityMediaReferences(
  db: AppDb,
  schoolId: string,
  resourceInternalIds: readonly string[],
) {
  if (resourceInternalIds.length === 0) return;
  await db
    .delete(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.resourceType, "community_content"),
        inArray(schema.mediaReferences.resourceInternalId, [...resourceInternalIds]),
      ),
    );
}

/**
 * The one way posts and comments are removed: they are soft-deleted (a post
 * takes its comments with it) and their media links dropped. Counts and
 * thread placeholders read `deleted_at`, so they stay right, and the points
 * they earned are taken back (#993). Returns how many live posts and comments
 * were removed.
 */
export async function removeCommunityContent(
  db: AppDb,
  schoolId: string,
  input: { postIds?: readonly string[]; commentIds?: readonly string[] },
  now: Date,
): Promise<{ posts: number; comments: number }> {
  const postIds = [...new Set(input.postIds ?? [])];
  const posts = postIds.length
    ? await db
        .update(schema.communityPosts)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(schema.communityPosts.schoolId, schoolId),
            inArray(schema.communityPosts.id, postIds),
            isNull(schema.communityPosts.deletedAt),
          ),
        )
        .returning({ id: schema.communityPosts.id })
    : [];
  const postComments = postIds.length
    ? await db
        .select({ id: schema.communityComments.id })
        .from(schema.communityComments)
        .where(inArray(schema.communityComments.postId, postIds))
    : [];
  const commentIds = [
    ...new Set([...(input.commentIds ?? []), ...postComments.map((row) => row.id)]),
  ];
  const comments = commentIds.length
    ? await db
        .update(schema.communityComments)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(schema.communityComments.schoolId, schoolId),
            inArray(schema.communityComments.id, commentIds),
            isNull(schema.communityComments.deletedAt),
          ),
        )
        .returning({ id: schema.communityComments.id })
    : [];
  await clearCommunityMediaReferences(db, schoolId, [...postIds, ...commentIds]);
  await pointsForRemovedContent(
    db,
    schoolId,
    { postIds: posts.map((row) => row.id), commentIds: comments.map((row) => row.id) },
    { now: () => now },
  );
  return { posts: posts.length, comments: comments.length };
}
