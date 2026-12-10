/**
 * Posts a member saved to read later (#1050). The list is private to the
 * member, saving notifies no one, and posts they can no longer open (the
 * space is gone from their access, or the post was deleted) drop out of it.
 */
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import {
  type CommunityLearnerViewer,
  type LearnerSpaceFeedPostDto,
  mapLearnerSpaceFeedPosts,
} from "./communities.js";
import * as schema from "./db/schema/index.js";
import { accessibleSpaceIds } from "./space-access.js";
import type { AppDb } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type LearnerSavedPostDto = LearnerSpaceFeedPostDto & { savedAt: string };

const saved = schema.communitySavedPosts;

/** Where the next page starts: the last saved post's save time and row id. */
export type SavedPostsCursor = { savedAt: Date; id: string };

const cursorSchema = z.object({
  a: z.string().datetime({ offset: true }),
  i: z.string().uuid(),
});

export function encodeSavedPostsCursor(cursor: SavedPostsCursor): string {
  return Buffer.from(
    JSON.stringify({ a: cursor.savedAt.toISOString(), i: cursor.id }),
  ).toString("base64url");
}

/** The cursor, or null when it is malformed. */
export function decodeSavedPostsCursor(value: string): SavedPostsCursor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = cursorSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { savedAt: new Date(parsed.data.a), id: parsed.data.i };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

/** The post, when it isn't deleted and is in a space the learner can open. */
async function openablePost(db: AppDb, viewer: CommunityLearnerViewer, postPublicId: string) {
  const [row] = await db
    .select({ id: schema.communityPosts.id, spaceId: schema.communityPosts.spaceId })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, viewer.schoolId),
        eq(schema.communityPosts.publicId, postPublicId),
        isNull(schema.communityPosts.deletedAt),
      ),
    )
    .limit(1);
  if (!row?.spaceId) return null;
  const accessible = await accessibleSpaceIds(
    db,
    viewer.schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  return accessible.has(row.spaceId) ? row : null;
}

/** Saves a post the learner can open. Saving it again keeps the first save time. */
export async function saveLearnerPost(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  postPublicId: string,
  clock: Clock,
): Promise<Result<{ saved: true }>> {
  const post = await openablePost(db, viewer, postPublicId);
  if (!post) return notFound();
  await db
    .insert(saved)
    .values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      schoolAccountId: viewer.learnerId,
      postId: post.id,
      savedAt: clock.now(),
    })
    .onConflictDoNothing({ target: [saved.schoolAccountId, saved.postId] });
  return { ok: true, value: { saved: true } };
}

/**
 * Takes a post off the learner's saved list. It works for a post they can no
 * longer open too, so nothing they saved is stuck there.
 */
export async function unsaveLearnerPost(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  postPublicId: string,
): Promise<Result<{ saved: false }>> {
  const [post] = await db
    .select({ id: schema.communityPosts.id })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, viewer.schoolId),
        eq(schema.communityPosts.publicId, postPublicId),
      ),
    )
    .limit(1);
  if (!post) return notFound();
  await db
    .delete(saved)
    .where(and(eq(saved.schoolAccountId, viewer.learnerId), eq(saved.postId, post.id)));
  return { ok: true, value: { saved: false } };
}

/**
 * The learner's saved posts, newest saved first, a page at a time. Only posts
 * that still exist in spaces they can open are listed.
 */
export async function listLearnerSavedPosts(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  options: { cursor?: string; limit: number },
): Promise<Result<{ items: LearnerSavedPostDto[]; nextCursor: string | null }>> {
  const cursor = options.cursor ? decodeSavedPostsCursor(options.cursor) : null;
  if (options.cursor && !cursor)
    return { ok: false, error: createPlatformError("validation_failed") };
  const accessible = await accessibleSpaceIds(
    db,
    viewer.schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  if (accessible.size === 0) return { ok: true, value: { items: [], nextCursor: null } };
  const conditions = [
    eq(saved.schoolId, viewer.schoolId),
    eq(saved.schoolAccountId, viewer.learnerId),
    isNull(schema.communityPosts.deletedAt),
    inArray(schema.communityPosts.spaceId, [...accessible]),
  ];
  if (cursor)
    conditions.push(
      or(
        lt(saved.savedAt, cursor.savedAt),
        and(eq(saved.savedAt, cursor.savedAt), lt(saved.id, cursor.id)),
      )!,
    );
  const rows = await db
    .select({ saved, post: schema.communityPosts, space: schema.spaces })
    .from(saved)
    .innerJoin(schema.communityPosts, eq(schema.communityPosts.id, saved.postId))
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
    .where(and(...conditions))
    .orderBy(desc(saved.savedAt), desc(saved.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const mapped = await mapLearnerSpaceFeedPosts(db, viewer, page);
  const savedAtByPost = new Map(
    page.map((row) => [row.post.publicId, serializeDate(row.saved.savedAt)]),
  );
  const last = page.at(-1);
  return {
    ok: true,
    value: {
      items: mapped.map((item) => ({ ...item, savedAt: savedAtByPost.get(item.id) ?? "" })),
      nextCursor:
        rows.length > options.limit && last
          ? encodeSavedPostsCursor({ savedAt: last.saved.savedAt, id: last.saved.id })
          : null,
    },
  };
}
