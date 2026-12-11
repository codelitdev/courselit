/**
 * The learner feed's orders and "new since your last visit" (#1049). The feed
 * query itself is `listLearnerSpaceFeed` in spaces.ts.
 *
 * Every order puts pinned posts first and pages by a keyset cursor over its
 * sort key, so a page never repeats or skips a post that didn't change.
 */
import type { CommunityFeedSort } from "@courselit/api-contract";
import { and, count, eq, gt, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { uuidv7, type Clock } from "@codelitdev/platform";
import { z } from "zod";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

const posts = schema.communityPosts;

/** Where the next page starts: the last post's sort key. */
export type FeedCursor = {
  sort: CommunityFeedSort;
  pinned: boolean;
  /** `activity`: last activity; `newest` and `top`: when it was posted. */
  at: Date;
  /** `top` only: reactions plus comments. */
  score: number | null;
  id: string;
};

const cursorSchema = z.object({
  s: z.enum(["activity", "newest", "top"]),
  p: z.boolean(),
  a: z.string().datetime({ offset: true }),
  n: z.number().int().nonnegative().nullable(),
  i: z.string().uuid(),
});

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(
    JSON.stringify({
      s: cursor.sort,
      p: cursor.pinned,
      a: cursor.at.toISOString(),
      n: cursor.score,
      i: cursor.id,
    }),
  ).toString("base64url");
}

/** The cursor, or null when it is malformed or from another order. */
export function decodeFeedCursor(
  value: string,
  sort: CommunityFeedSort,
): FeedCursor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = cursorSchema.safeParse(raw);
  if (!parsed.success || parsed.data.s !== sort) return null;
  if ((sort === "top") !== (parsed.data.n !== null)) return null;
  return {
    sort,
    pinned: parsed.data.p,
    at: new Date(parsed.data.a),
    score: parsed.data.n,
    id: parsed.data.i,
  };
}

/** Reactions on the post plus its comments and replies: the `top` order's score. */
export const feedTopScore = sql<number>`((select count(*) from ${schema.communityReactions} where ${schema.communityReactions.communityId} = ${posts.communityId} and ${schema.communityReactions.entityType} = 'post' and ${schema.communityReactions.entityId} = ${posts.id}) + (select count(*) from ${schema.communityComments} where ${schema.communityComments.postId} = ${posts.id} and ${schema.communityComments.deletedAt} is null))::int`;

/** The time column an order sorts by. */
export function feedTimeColumn(sort: CommunityFeedSort) {
  return sort === "activity" ? posts.lastActivityAt : posts.createdAt;
}

/**
 * Posts after the cursor in the order `pinned desc, [score desc,] time desc,
 * id desc`.
 */
export function feedAfterCursor(cursor: FeedCursor): SQL {
  const time = feedTimeColumn(cursor.sort);
  const afterTime = or(
    lt(time, cursor.at),
    and(eq(time, cursor.at), lt(posts.id, cursor.id)),
  )!;
  const afterKey =
    cursor.sort === "top" && cursor.score !== null
      ? or(
          sql`${feedTopScore} < ${cursor.score}`,
          and(sql`${feedTopScore} = ${cursor.score}`, afterTime),
        )!
      : afterTime;
  return cursor.pinned
    ? or(eq(posts.pinned, false), and(eq(posts.pinned, true), afterKey))!
    : and(eq(posts.pinned, false), afterKey)!;
}

/** When the learner last looked at the home feed (no space) or a space's feed. */
export async function feedLastSeenAt(
  db: AppDb,
  account: { schoolId: string; schoolAccountId: string },
  spaceId: string | null,
): Promise<Date | null> {
  const [row] = await db
    .select({ seenAt: schema.spaceFeedVisits.seenAt })
    .from(schema.spaceFeedVisits)
    .where(
      and(
        eq(schema.spaceFeedVisits.schoolId, account.schoolId),
        eq(schema.spaceFeedVisits.schoolAccountId, account.schoolAccountId),
        spaceId === null
          ? isNull(schema.spaceFeedVisits.spaceId)
          : eq(schema.spaceFeedVisits.spaceId, spaceId),
      ),
    )
    .limit(1);
  return row?.seenAt ?? null;
}

/** Records a look at a feed now; returns the time recorded. */
export async function recordFeedVisit(
  db: AppDb,
  account: { schoolId: string; schoolAccountId: string },
  spaceId: string | null,
  clock: Clock,
): Promise<Date> {
  const seenAt = clock.now();
  await db
    .insert(schema.spaceFeedVisits)
    .values({
      id: uuidv7(clock),
      schoolId: account.schoolId,
      schoolAccountId: account.schoolAccountId,
      spaceId,
      seenAt,
    })
    .onConflictDoUpdate({
      target: [schema.spaceFeedVisits.schoolAccountId, schema.spaceFeedVisits.spaceId],
      set: { seenAt },
    });
  return seenAt;
}

/** Per post: comments and replies by others written after `since`. */
export async function newCommentCounts(
  db: AppDb,
  schoolId: string,
  viewerAccountId: string,
  postIds: readonly string[],
  since: Date | null,
): Promise<Map<string, number>> {
  if (!since || postIds.length === 0) return new Map();
  const comments = schema.communityComments;
  const rows = await db
    .select({ postId: comments.postId, count: count(comments.id) })
    .from(comments)
    .where(
      and(
        eq(comments.schoolId, schoolId),
        inArray(comments.postId, [...postIds]),
        isNull(comments.deletedAt),
        gt(comments.createdAt, since),
        or(isNull(comments.schoolAccountId), ne(comments.schoolAccountId, viewerAccountId)),
      ),
    )
    .groupBy(comments.postId);
  return new Map(rows.map((row) => [row.postId, Number(row.count)]));
}

/** Whether a post is new to the viewer: someone else's, posted after `since`. */
export function isNewFeedPost(
  post: { createdAt: Date; schoolAccountId: string | null },
  viewerAccountId: string,
  since: Date | null,
): boolean {
  return (
    since !== null &&
    post.createdAt.getTime() > since.getTime() &&
    post.schoolAccountId !== viewerAccountId
  );
}

/** Moves a post up the "Latest activity" order: someone commented on it. */
export async function bumpPostActivity(db: AppDb, postId: string, at: Date) {
  await db
    .update(posts)
    .set({ lastActivityAt: at })
    .where(and(eq(posts.id, postId), lt(posts.lastActivityAt, at)));
}
