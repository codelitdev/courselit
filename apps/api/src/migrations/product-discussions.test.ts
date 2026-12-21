import { describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { asc, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { importSchoolBundle } from "./school-import.js";

const DOMAIN_ID = "65a000000000000000000001";
const domain = { $oid: DOMAIN_ID };

function doc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

function at(minute: number) {
  return { $date: `2025-06-01T00:${String(minute).padStart(2, "0")}:00.000Z` };
}

const target = (entityType: "product" | "lesson", entityId: string) => ({
  domain,
  productId: "course-1",
  entityType,
  entityId,
});

/** A v0 school with no community, and a discussed course. */
function bundle(): Bundle {
  const collections: Record<string, unknown[]> = {
    domains: [{ _id: domain, name: "discussing-school", email: "owner@example.com", settings: { title: "Discussing" } }],
    users: [
      { _id: { $oid: "65a000000000000000000010" }, userId: "owner-user", domain, email: "owner@example.com", name: "Owner", permissions: ["course:manage", "site:manage"] },
      { _id: { $oid: "65a000000000000000000011" }, userId: "learner-user", domain, email: "learner@example.com", name: "Learner", permissions: ["course:enroll"] },
    ],
    courses: [
      {
        _id: { $oid: "65a000000000000000000040" },
        courseId: "course-1",
        domain,
        title: "Course",
        slug: "course",
        type: "course",
        creatorId: "owner-user",
        published: true,
        privacy: "public",
        discussions: true,
        groups: [{ _id: "group-1", name: "Section", rank: 1, lessonsOrder: ["lesson-1"] }],
        lessons: ["lesson-1"],
      },
    ],
    lessons: [
      { lessonId: "lesson-1", courseId: "course-1", groupId: "group-1", domain, title: "First lesson", type: "text", content: doc("Hi"), published: true },
    ],
    productdiscussioncomments: [
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000100" }, commentId: "comment-1", userId: "learner-user", content: doc("About the course"), createdAt: at(1), updatedAt: at(1) },
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000101" }, commentId: "comment-2", userId: "learner-user", content: doc("About the lesson"), isEdited: true, createdAt: at(2), updatedAt: at(3) },
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000102" }, commentId: "comment-3", productId: "gone", userId: "learner-user", content: doc("Orphan"), createdAt: at(4), updatedAt: at(4) },
    ],
    productdiscussionreplies: [
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000110" }, commentId: "comment-2", replyId: "reply-1", userId: "owner-user", content: doc("Thanks"), createdAt: at(5), updatedAt: at(5) },
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000111" }, commentId: "comment-2", replyId: "reply-2", parentReplyId: "reply-1", userId: "learner-user", content: doc("Welcome"), createdAt: at(6), updatedAt: at(6) },
    ],
    productdiscussionlikes: [
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000120" }, contentType: "comment", contentId: "comment-1", userId: "owner-user", createdAt: at(7) },
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000122" }, contentType: "comment", contentId: "comment-1", userId: "owner-user", createdAt: at(9) },
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000121" }, contentType: "reply", contentId: "reply-1", commentId: "comment-2", userId: "learner-user", createdAt: at(8) },
    ],
    productdiscussionsubscribers: [
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000130" }, subscriptionId: "sub-1", userId: "learner-user", subscription: true },
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000131" }, subscriptionId: "sub-2", userId: "learner-user", subscription: true },
      { ...target("product", "course-1"), _id: { $oid: "65a000000000000000000132" }, subscriptionId: "sub-3", userId: "owner-user", subscription: false },
    ],
    productdiscussionreports: [
      { ...target("lesson", "lesson-1"), _id: { $oid: "65a000000000000000000140" }, reportId: "report-1", contentType: "reply", contentId: "reply-2", commentId: "comment-2", userId: "owner-user", reason: "Spam", status: "pending", createdAt: at(9), updatedAt: at(9) },
    ],
    productdiscussionsummaries: [{ ...target("product", "course-1"), _id: { $oid: "65a000000000000000000150" }, commentsCount: 2 }],
    notificationpreferences: [
      { _id: { $oid: "65a000000000000000000160" }, domain, userId: "learner-user", activityType: "course_discussion_comment_created", channels: ["email"] },
    ],
  };
  return {
    header: { format: "courselit-v0-bundle", version: 1, createdAt: "2026-12-21T00:00:00.000Z", writtenBy: "test", source: { domainId: DOMAIN_ID, name: "discussing-school" } },
    collections: new Map(Object.entries(collections)),
    summary: {},
  } as Bundle;
}

describe.serial("v0 product discussions in an import", () => {
  it("moves a course's discussion into its space in the school's community", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-21T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const db = runtime.db;
    try {
      const report = await importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: true });
      expect(report.status).toBe("imported");
      for (const name of Object.keys(report.notImported)) expect(name).not.toStartWith("productdiscussion");
      const step = report.steps.find((item) => item.name === "product_discussions")!;
      expect(step.counts).toMatchObject({
        communitiesCreated: 1,
        discussionSpaces: 1,
        comments: 2,
        replies: 2,
        likes: 2,
        followers: 1,
        reports: 1,
        rejected: 1,
        // A turned-off subscription, a repeat follow and a repeat like.
        skipped: 3,
      });
      expect(step.counts.seen).toBe(step.counts.ready + step.counts.rejected + step.counts.skipped);
      expect(step.rejectionByCode).toEqual({ product_mapping_missing: 1 });
      const notifications = report.steps.find((item) => item.name === "notifications")!;
      expect(notifications.rejectionByCode).toEqual({});
      expect(notifications.counts).toMatchObject({ discussionPreferencesSkipped: 1 });

      // A new school's community, hidden until launched.
      const communities = await db.select().from(schema.communities);
      expect(communities.map((row) => row.enabled)).toEqual([false]);
      const [product] = await db.select().from(schema.products).where(eq(schema.products.publicId, "course-1"));
      expect(product!.discussions).toBe(true);
      expect(product!.discussionSpaceId).not.toBeNull();

      const posts = await db.select().from(schema.communityPosts).orderBy(asc(schema.communityPosts.createdAt));
      expect(posts.map((row) => [row.publicId, row.title, row.spaceId === product!.discussionSpaceId])).toEqual([
        ["comment-1", "", true],
        ["comment-2", "First lesson", true],
      ]);
      expect(posts[1]!.editedAt).not.toBeNull();
      expect(posts[1]!.lastActivityAt.toISOString()).toBe("2025-06-01T00:06:00.000Z");
      expect(JSON.parse(posts[1]!.content)).toEqual(doc("About the lesson"));

      const comments = await db.select().from(schema.communityComments).orderBy(asc(schema.communityComments.createdAt));
      expect(comments.map((row) => row.publicId)).toEqual(["reply-1", "reply-2"]);
      expect(comments[0]!.parentCommentId).toBeNull();
      expect(comments[1]!.parentCommentId).toBe(comments[0]!.id);

      const reactions = await db.select().from(schema.communityReactions);
      expect(reactions.map((row) => [row.entityType, row.emoji]).sort()).toEqual([
        ["comment", "👍"],
        ["post", "👍"],
      ]);
      const [reportRow] = await db.select().from(schema.communityReports);
      expect(reportRow).toMatchObject({ contentType: "reply", contentId: comments[1]!.id, contentParentId: comments[0]!.id, reason: "Spam" });
      const followers = await db.select().from(schema.spaceFollowers).where(eq(schema.spaceFollowers.spaceId, product!.discussionSpaceId!));
      expect(followers).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });
});
