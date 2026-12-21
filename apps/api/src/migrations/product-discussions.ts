/**
 * A v0 school's course discussions into 1.0, where a course's discussion is a
 * space of the school's community, tied to the course (`products.discussion
 * _space_id`). v0's comments become posts in that space, their replies the
 * posts' comments (a reply to a reply stays one), likes 👍 reactions,
 * reports community reports, and a subscription to a course or lesson's
 * discussion a follow of the course's space.
 *
 * A comment on a lesson's discussion is titled after the lesson, since the
 * space is the course's. The course's discussion setting moves as it was:
 * a course that had them switched off keeps its comments in a space learners
 * don't see until the owner switches discussions on.
 *
 * Every 1.0 school has a community, hidden until launched; a school v0 had
 * none for gets one here, as a new school would, when it has a discussion.
 * Runs after products, learners and communities.
 */
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { enableProductDiscussionSpace, provisionSchoolCommunity } from "../spaces.js";
import type { AppDb } from "../types.js";

const SOURCE_SYSTEM = "courselit-mongo";

export const DISCUSSION_COLLECTIONS = {
  comments: "productdiscussioncomments",
  replies: "productdiscussionreplies",
  likes: "productdiscussionlikes",
  subscribers: "productdiscussionsubscribers",
  reports: "productdiscussionreports",
  /** Counts v0 kept for its lists; 1.0 counts from the rows themselves. */
  summaries: "productdiscussionsummaries",
} as const;

/** What a 👍 is in 1.0's reactions; v0 only had likes. */
const LIKE = "👍";

type JsonRecord = Record<string, unknown>;

export type ProductDiscussionRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code:
    | "invalid_record"
    | "product_mapping_missing"
    | "product_not_course"
    | "author_not_found"
    | "comment_mapping_missing"
    | "content_mapping_missing";
  details: Record<string, string | null>;
};

export type LegacyProductDiscussions = {
  comments: readonly unknown[];
  replies: readonly unknown[];
  likes: readonly unknown[];
  subscribers: readonly unknown[];
  reports: readonly unknown[];
  /** The school's v0 lessons, for the titles of lesson discussions. */
  lessons: readonly unknown[];
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function idOf(value: unknown): string | null {
  const record = asRecord(value);
  if (record && typeof record.$oid === "string") return record.$oid;
  return text(value) || null;
}

function dateOf(value: unknown): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  const record = asRecord(value);
  const raw = record?.$date ?? value;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** v0 kept a discussion's text as a Tiptap document; 1.0 keeps its JSON. */
function contentOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

export async function importLegacyProductDiscussions(
  db: AppDb,
  input: {
    schoolId: string;
    data: LegacyProductDiscussions;
    clock: Clock;
    mode: "dry_run" | "apply";
    sourceSystem?: string;
  },
) {
  const { data, mode, clock } = input;
  const apply = mode === "apply";
  const now = clock.now();
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(clock);
  const counts = {
    seen:
      data.comments.length +
      data.replies.length +
      data.likes.length +
      data.subscribers.length +
      data.reports.length,
    ready: 0,
    imported: 0,
    rejected: 0,
    /** Turned-off subscriptions and repeated likes or follows, which 1.0 keeps once. */
    skipped: 0,
    discussionSpaces: 0,
    communitiesCreated: 0,
    comments: 0,
    replies: 0,
    likes: 0,
    followers: 0,
    reports: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: ProductDiscussionRejection[] = [];
  const reject = (
    sourceCollection: string,
    sourceId: string | null,
    code: ProductDiscussionRejection["code"],
    details: ProductDiscussionRejection["details"] = {},
  ) => {
    rejections.push({ sourceCollection, sourceId, code, details });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };
  const mapping = async (sourceCollection: string, sourceId: string, targetTable: string, targetId: string) => {
    await db.insert(schema.migrationMappings).values({
      id: uuidv7(clock),
      sourceSystem,
      sourceCollection,
      sourceId,
      targetTable,
      targetId,
      schoolId: input.schoolId,
      runId,
      createdAt: now,
    });
  };

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "product_discussions",
    mode,
    status: "running",
    counts: { ...counts },
    startedAt: now,
  });

  // The school's accounts by v0 user ID.
  const accountRows = await db
    .select({ sourceId: schema.migrationMappings.sourceId, targetId: schema.migrationMappings.targetId })
    .from(schema.migrationMappings)
    .where(
      and(
        eq(schema.migrationMappings.schoolId, input.schoolId),
        eq(schema.migrationMappings.sourceSystem, sourceSystem),
        eq(schema.migrationMappings.sourceCollection, "users"),
        eq(schema.migrationMappings.targetTable, "school_accounts"),
      ),
    );
  const accounts = new Map(accountRows.map((row) => [row.sourceId, row.targetId]));
  const lessonTitles = new Map<string, string>();
  for (const raw of data.lessons) {
    const lesson = asRecord(raw);
    const id = text(lesson?.lessonId);
    if (id) lessonTitles.set(id, text(lesson?.title));
  }

  const products = await db
    .select()
    .from(schema.products)
    .where(eq(schema.products.schoolId, input.schoolId));
  const productsByPublicId = new Map(products.map((row) => [row.publicId, row]));

  // A course needs its space when its discussions are on or v0 has some of
  // its discussion to keep.
  const discussed = new Set<string>();
  for (const raw of data.comments) discussed.add(text(asRecord(raw)?.productId));
  for (const raw of data.subscribers) discussed.add(text(asRecord(raw)?.productId));
  const needsSpace = products.filter(
    (row) => row.kind === "course" && (row.discussions || discussed.has(row.publicId)),
  );

  let communityId: string | null = null;
  const spaceOf = new Map<string, string>();
  if (needsSpace.length > 0) {
    const [community] = await db
      .select({ id: schema.communities.id })
      .from(schema.communities)
      .where(and(eq(schema.communities.schoolId, input.schoolId), isNull(schema.communities.deletedAt)))
      .limit(1);
    communityId = community?.id ?? null;
    if (!communityId) {
      counts.communitiesCreated = 1;
      if (apply) communityId = await provisionCommunity(db, input.schoolId, clock);
    }
    for (const product of needsSpace) {
      if (!product.discussionSpaceId) counts.discussionSpaces += 1;
      const spaceId = apply
        ? await enableProductDiscussionSpace(db, input.schoolId, product, clock)
        : (product.discussionSpaceId ?? uuidv7(clock));
      if (apply && !product.discussionSpaceId) {
        await db
          .update(schema.products)
          .set({ discussionSpaceId: spaceId })
          .where(eq(schema.products.id, product.id));
      }
      spaceOf.set(product.publicId, spaceId);
    }
  }

  /** The course a v0 discussion record is about, or a rejection. */
  const courseOf = (collection: string, sourceId: string | null, record: JsonRecord) => {
    const productId = text(record.productId);
    const product = productsByPublicId.get(productId);
    if (!product) {
      reject(collection, sourceId, "product_mapping_missing", { productId: productId || null });
      return null;
    }
    if (product.kind !== "course") {
      reject(collection, sourceId, "product_not_course", { productId });
      return null;
    }
    return { product, spaceId: spaceOf.get(productId)! };
  };

  // Replies, by comment, so a post's latest activity counts them.
  const lastReply = new Map<string, Date>();
  for (const raw of data.replies) {
    const record = asRecord(raw);
    const commentId = text(record?.commentId);
    const createdAt = dateOf(record?.createdAt);
    if (!commentId || !createdAt || record?.deleted === true) continue;
    const latest = lastReply.get(commentId);
    if (!latest || createdAt > latest) lastReply.set(commentId, createdAt);
  }

  // Comments → posts.
  const posts = new Map<string, string>();
  for (const raw of data.comments) {
    const record = asRecord(raw);
    const sourceId = text(record?.commentId) || null;
    if (!record || !sourceId) {
      reject(DISCUSSION_COLLECTIONS.comments, sourceId, "invalid_record");
      continue;
    }
    const course = courseOf(DISCUSSION_COLLECTIONS.comments, sourceId, record);
    if (!course) continue;
    const author = accounts.get(text(record.userId));
    if (!author) {
      reject(DISCUSSION_COLLECTIONS.comments, sourceId, "author_not_found");
      continue;
    }
    const createdAt = dateOf(record.createdAt) ?? now;
    const updatedAt = dateOf(record.updatedAt) ?? createdAt;
    const id = uuidv7(clock);
    posts.set(sourceId, id);
    counts.ready += 1;
    if (!apply) continue;
    const latestReply = lastReply.get(sourceId);
    await db.insert(schema.communityPosts).values({
      id,
      publicId: sourceId,
      schoolId: input.schoolId,
      communityId: communityId!,
      schoolAccountId: author,
      title:
        text(record.entityType) === "lesson"
          ? (lessonTitles.get(text(record.entityId)) ?? "")
          : "",
      content: contentOf(record.content),
      spaceId: course.spaceId,
      lastActivityAt: latestReply && latestReply > createdAt ? latestReply : createdAt,
      editedAt: record.isEdited === true ? updatedAt : null,
      deletedAt: record.deleted === true ? (dateOf(record.deletedAt) ?? updatedAt) : null,
      createdAt,
      updatedAt,
    });
    await mapping(DISCUSSION_COLLECTIONS.comments, sourceId, "communityPosts", id);
    counts.comments += 1;
    counts.imported += 1;
  }

  // Replies → the post's comments, oldest first so a reply's parent exists.
  const replies = new Map<string, { id: string; postId: string; parentId: string | null }>();
  const orderedReplies = [...data.replies].sort(
    (left, right) =>
      (dateOf(asRecord(left)?.createdAt)?.getTime() ?? 0) -
      (dateOf(asRecord(right)?.createdAt)?.getTime() ?? 0),
  );
  for (const raw of orderedReplies) {
    const record = asRecord(raw);
    const sourceId = text(record?.replyId) || null;
    if (!record || !sourceId) {
      reject(DISCUSSION_COLLECTIONS.replies, sourceId, "invalid_record");
      continue;
    }
    const postId = posts.get(text(record.commentId));
    if (!postId) {
      reject(DISCUSSION_COLLECTIONS.replies, sourceId, "comment_mapping_missing", {
        commentId: text(record.commentId) || null,
      });
      continue;
    }
    const author = accounts.get(text(record.userId));
    if (!author) {
      reject(DISCUSSION_COLLECTIONS.replies, sourceId, "author_not_found");
      continue;
    }
    const parentSourceId = text(record.parentReplyId);
    const parent = parentSourceId ? replies.get(parentSourceId) : undefined;
    if (parentSourceId && !parent) {
      reject(DISCUSSION_COLLECTIONS.replies, sourceId, "comment_mapping_missing", {
        parentReplyId: parentSourceId,
      });
      continue;
    }
    const createdAt = dateOf(record.createdAt) ?? now;
    const updatedAt = dateOf(record.updatedAt) ?? createdAt;
    const id = uuidv7(clock);
    replies.set(sourceId, { id, postId, parentId: parent?.id ?? null });
    counts.ready += 1;
    if (!apply) continue;
    await db.insert(schema.communityComments).values({
      id,
      publicId: sourceId,
      schoolId: input.schoolId,
      communityId: communityId!,
      postId,
      parentCommentId: parent?.id ?? null,
      schoolAccountId: author,
      content: contentOf(record.content),
      editedAt: record.isEdited === true ? updatedAt : null,
      deletedAt: record.deleted === true ? (dateOf(record.deletedAt) ?? updatedAt) : null,
      createdAt,
      updatedAt,
    });
    await mapping(DISCUSSION_COLLECTIONS.replies, sourceId, "communityComments", id);
    counts.replies += 1;
    counts.imported += 1;
  }

  /** What a like or report points at: a post, or one of its comments. */
  const contentOfRecord = (record: JsonRecord) => {
    const contentId = text(record.contentId);
    if (text(record.contentType) === "reply") {
      const reply = replies.get(contentId);
      // 1.0 calls a comment on a post a comment, and one on a comment a reply.
      if (!reply) return null;
      return reply.parentId
        ? { type: "reply" as const, id: reply.id, parentId: reply.parentId }
        : { type: "comment" as const, id: reply.id, parentId: null };
    }
    const post = posts.get(contentId);
    return post ? { type: "post" as const, id: post, parentId: null } : null;
  };

  const liked = new Set<string>();
  for (const raw of data.likes) {
    const record = asRecord(raw);
    const sourceId = idOf(record?._id);
    if (!record || !sourceId) {
      reject(DISCUSSION_COLLECTIONS.likes, sourceId, "invalid_record");
      continue;
    }
    const target = contentOfRecord(record);
    if (!target) {
      reject(DISCUSSION_COLLECTIONS.likes, sourceId, "content_mapping_missing");
      continue;
    }
    const author = accounts.get(text(record.userId));
    if (!author) {
      reject(DISCUSSION_COLLECTIONS.likes, sourceId, "author_not_found");
      continue;
    }
    const key = `${target.id}:${author}`;
    if (liked.has(key)) {
      counts.skipped += 1;
      continue;
    }
    liked.add(key);
    counts.ready += 1;
    if (!apply) continue;
    const id = uuidv7(clock);
    await db.insert(schema.communityReactions).values({
      id,
      publicId: sourceId,
      schoolId: input.schoolId,
      communityId: communityId!,
      entityType: target.type,
      entityId: target.id,
      emoji: LIKE,
      schoolAccountId: author,
      createdAt: dateOf(record.createdAt),
    });
    await mapping(DISCUSSION_COLLECTIONS.likes, sourceId, "communityReactions", id);
    counts.likes += 1;
    counts.imported += 1;
  }

  // v0 subscribed people to a course's or a lesson's discussion; 1.0 follows
  // the course's space. One follow per person and course.
  const followed = new Set<string>();
  for (const raw of data.subscribers) {
    const record = asRecord(raw);
    const sourceId = text(record?.subscriptionId) || idOf(record?._id);
    if (!record || !sourceId) {
      reject(DISCUSSION_COLLECTIONS.subscribers, sourceId, "invalid_record");
      continue;
    }
    if (record.subscription === false) {
      counts.skipped += 1;
      continue;
    }
    const course = courseOf(DISCUSSION_COLLECTIONS.subscribers, sourceId, record);
    if (!course) continue;
    const account = accounts.get(text(record.userId));
    if (!account) {
      reject(DISCUSSION_COLLECTIONS.subscribers, sourceId, "author_not_found");
      continue;
    }
    const key = `${course.spaceId}:${account}`;
    if (followed.has(key)) {
      counts.skipped += 1;
      continue;
    }
    followed.add(key);
    counts.ready += 1;
    if (!apply) continue;
    await db
      .insert(schema.spaceFollowers)
      .values({
        id: uuidv7(clock),
        schoolId: input.schoolId,
        spaceId: course.spaceId,
        schoolAccountId: account,
        createdAt: dateOf(record.createdAt) ?? now,
      })
      .onConflictDoNothing();
    counts.followers += 1;
    counts.imported += 1;
  }

  for (const raw of data.reports) {
    const record = asRecord(raw);
    const sourceId = text(record?.reportId) || null;
    if (!record || !sourceId) {
      reject(DISCUSSION_COLLECTIONS.reports, sourceId, "invalid_record");
      continue;
    }
    const target = contentOfRecord(record);
    if (!target) {
      reject(DISCUSSION_COLLECTIONS.reports, sourceId, "content_mapping_missing");
      continue;
    }
    const reporter = accounts.get(text(record.userId));
    if (!reporter) {
      reject(DISCUSSION_COLLECTIONS.reports, sourceId, "author_not_found");
      continue;
    }
    counts.ready += 1;
    if (!apply) continue;
    const status = text(record.status).toLowerCase();
    const createdAt = dateOf(record.createdAt) ?? now;
    const id = uuidv7(clock);
    await db.insert(schema.communityReports).values({
      id,
      publicId: sourceId,
      schoolId: input.schoolId,
      communityId: communityId!,
      contentType: target.type,
      contentId: target.id,
      contentParentId: target.parentId,
      schoolAccountId: reporter,
      reason: text(record.reason),
      status: status === "accepted" || status === "rejected" ? status : "pending",
      rejectionReason: text(record.rejectionReason) || null,
      createdAt,
      updatedAt: dateOf(record.updatedAt) ?? createdAt,
    });
    await mapping(DISCUSSION_COLLECTIONS.reports, sourceId, "communityReports", id);
    counts.reports += 1;
    counts.imported += 1;
  }

  if (rejections.length > 0) {
    await db.insert(schema.migrationRejections).values(
      rejections.map((item) => ({
        id: uuidv7(clock),
        runId,
        sourceSystem,
        sourceCollection: item.sourceCollection,
        sourceId: item.sourceId,
        code: item.code,
        details: item.details,
        createdAt: now,
      })),
    );
  }
  await db
    .update(schema.migrationRuns)
    .set({ status: "succeeded", counts: { ...counts }, completedAt: clock.now() })
    .where(eq(schema.migrationRuns.id, runId));
  return { runId, counts, rejectionByCode, rejections };
}

/** The community a new 1.0 school gets, with its owner as moderator. */
async function provisionCommunity(db: AppDb, schoolId: string, clock: Clock): Promise<string> {
  const [owner] = await db
    .select({
      schoolName: schema.schools.name,
      schoolAccountId: schema.schoolAccounts.id,
      schoolAccountPublicId: schema.schoolAccounts.publicId,
      userId: schema.schoolAccounts.userId,
    })
    .from(schema.memberships)
    .innerJoin(schema.schoolAccounts, eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId))
    .innerJoin(schema.schools, eq(schema.schools.id, schema.memberships.schoolId))
    .where(and(eq(schema.memberships.schoolId, schoolId), eq(schema.memberships.isOwner, true)))
    .limit(1);
  if (!owner) throw new Error("The imported school has no owner.");
  await provisionSchoolCommunity(
    db,
    {
      schoolId,
      schoolName: owner.schoolName,
      principalId: owner.userId,
      schoolAccountId: owner.schoolAccountId,
      schoolAccountPublicId: owner.schoolAccountPublicId,
    },
    clock,
  );
  const [community] = await db
    .select({ id: schema.communities.id })
    .from(schema.communities)
    .where(and(eq(schema.communities.schoolId, schoolId), isNull(schema.communities.deletedAt)))
    .limit(1);
  return community!.id;
}
