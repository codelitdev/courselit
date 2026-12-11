import { COMMUNITY_CONTENT_MAX_LENGTH } from "@courselit/api-contract/community-content";
import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./test-learner-auth.js";
import type { Clock } from "@codelitdev/platform";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

/** A clock the test moves on, so an edit gets a later time than the post. */
function settableClock(start: string): Clock & { set(at: Date): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(next: Date) {
      at = next;
    },
  };
}

type Post = {
  id: string;
  title: string;
  content: string;
  spaceId: string | null;
  editedAt: string | null;
};

async function setup() {
  const clock = settableClock("2026-03-04T00:00:00.000Z");
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  const world = await seedWorld(runtime, clock);
  const ownerHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const [community] = await runtime.db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));

  const listed = await dispatch(runtime, {
    method: "GET",
    path: "/v1/spaces",
    headers: ownerHeaders,
  });
  const generalId = (listed.body as { items: Array<{ id: string }> }).items[0]!.id;
  const createSpace = async (name: string, whoCanPost: "members" | "admin") => {
    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers: ownerHeaders,
      body: { name, whoCanPost, unlocks: [{ entityType: "community", planIds: [] }] },
    });
    expect(created.status).toBe(201);
    return (created.body as { id: string }).id;
  };
  const showcaseId = await createSpace("Showcase", "members");
  const announcementsId = await createSpace("Announcements", "admin");

  let memberships = 0;
  const signUpMember = async (email: string, role: "post" | "moderate" = "post") => {
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email.split("@")[0],
      },
    });
    expect(signedUp.status).toBe(201);
    const [account] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    memberships += 1;
    await runtime.db.insert(schema.learnerMemberships).values({
      id: `88888888-8888-4888-8888-${String(memberships).padStart(12, "0")}`,
      publicId: `lrm_post_editor_${memberships}`,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: community!.publicId,
      paymentPlanId: null,
      status: "active",
      role,
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    return {
      accountId: account!.id,
      headers: {
        cookie: learnerCookie(signedUp),
        "x-school-id": world.schoolA.publicId,
      },
    };
  };
  const author = await signUpMember("post-author@example.com");
  const other = await signUpMember("post-reader@example.com");
  const moderator = await signUpMember("post-moderator@example.com", "moderate");
  /** A team member who moderates communities, signed in on the learner site. */
  const teamModerator = await signUpMember("post-team-moderator@example.com");
  await runtime.db.insert(schema.memberships).values({
    id: crypto.randomUUID(),
    publicId: `mem_${crypto.randomUUID()}`,
    schoolId: world.schoolA.id,
    schoolAccountId: teamModerator.accountId,
    isOwner: false,
    permissions: ["communities:read", "communities:moderate"],
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });

  const createPost = async (title: string) => {
    const created = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${generalId}/posts`,
      headers: author.headers,
      body: { title, content: "First draft" },
    });
    expect(created.status).toBe(201);
    return (created.body as { id: string }).id;
  };
  const patch = (headers: Record<string, string>, postId: string, body: object) =>
    dispatch(runtime, {
      method: "PATCH",
      path: `/v1/learner/community-posts/${postId}`,
      headers,
      body,
    });
  const remove = (headers: Record<string, string>, postId: string) =>
    dispatch(runtime, {
      method: "DELETE",
      path: `/v1/learner/community-posts/${postId}`,
      headers,
    });
  const feedIds = async (headers: Record<string, string>, spaceId?: string) => {
    const feed = await dispatch(runtime, {
      method: "GET",
      path: spaceId ? `/v1/learner/feed?spaceId=${spaceId}` : "/v1/learner/feed",
      headers,
    });
    expect(feed.status).toBe(200);
    return (feed.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
  };
  return {
    runtime,
    clock,
    world,
    generalId,
    showcaseId,
    announcementsId,
    ownerHeaders,
    author,
    other,
    moderator,
    teamModerator,
    createPost,
    patch,
    remove,
    feedIds,
  };
}

describe.serial("members edit and delete their own posts (#1039)", () => {
  it("lets only the author edit, marks the post edited, and keeps the content limit", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Typo in titel");

      const notAuthor = await t.patch(t.other.headers, postId, { title: "Hijacked" });
      expect(notAuthor.status).toBe(403);
      const missing = await t.patch(t.author.headers, "pst_missing", { title: "Nope" });
      expect(missing.status).toBe(404);

      t.clock.set(new Date("2026-03-04T01:00:00.000Z"));
      const edited = await t.patch(t.author.headers, postId, {
        title: "Typo in title",
        content: "Second draft",
      });
      expect(edited.status).toBe(200);
      expect(edited.body).toMatchObject({
        id: postId,
        title: "Typo in title",
        content: "Second draft",
        spaceId: t.generalId,
        editedAt: "2026-03-04T01:00:00.000Z",
      });

      const read = await t.runtime.db
        .select({ title: schema.communityPosts.title })
        .from(schema.communityPosts)
        .where(eq(schema.communityPosts.publicId, postId));
      expect(read[0]?.title).toBe("Typo in title");

      const tooLong = await t.patch(t.author.headers, postId, {
        content: "x".repeat(COMMUNITY_CONTENT_MAX_LENGTH + 1),
      });
      expect(tooLong.status).toBe(400);
      const blankTitle = await t.patch(t.author.headers, postId, { title: "  " });
      expect(blankTitle.status).toBe(400);

      // Pinning stays with moderators, even for the author.
      const pin = await t.patch(t.author.headers, postId, { pinned: true });
      expect(pin.status).toBe(403);
    } finally {
      await t.runtime.close();
    }
  });

  it("moves a post only to a space the author can post in", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Wrong space");

      const notAuthor = await t.patch(t.other.headers, postId, { spaceId: t.showcaseId });
      expect(notAuthor.status).toBe(403);
      const adminOnly = await t.patch(t.author.headers, postId, {
        spaceId: t.announcementsId,
      });
      expect(adminOnly.status).toBe(403);
      const unknown = await t.patch(t.author.headers, postId, { spaceId: "spc_missing" });
      expect(unknown.status).toBe(404);

      t.clock.set(new Date("2026-03-04T02:00:00.000Z"));
      const moved = await t.patch(t.author.headers, postId, { spaceId: t.showcaseId });
      expect(moved.status).toBe(200);
      // A move alone doesn't say "Edited".
      expect(moved.body).toMatchObject({ spaceId: t.showcaseId, editedAt: null });
      expect(await t.feedIds(t.other.headers, t.showcaseId)).toContain(postId);
      expect(await t.feedIds(t.other.headers, t.generalId)).not.toContain(postId);

      const oldUrl = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/spaces/${t.generalId}/posts/${postId}`,
        headers: t.other.headers,
      });
      expect(oldUrl.status).toBe(404);
      const newUrl = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/spaces/${t.showcaseId}/posts/${postId}`,
        headers: t.other.headers,
      });
      expect(newUrl.status).toBe(200);
      expect((newUrl.body as Post).spaceId).toBe(t.showcaseId);
    } finally {
      await t.runtime.close();
    }
  });

  it("lets only the author delete, and the post and its comments leave the feed", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Delete me");
      const commented = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/learner/community-posts/${postId}/comments`,
        headers: t.other.headers,
        body: { content: "Nice" },
      });
      expect(commented.status).toBe(201);
      expect(await t.feedIds(t.other.headers)).toContain(postId);

      const notAuthor = await t.remove(t.other.headers, postId);
      expect(notAuthor.status).toBe(403);
      const missing = await t.remove(t.author.headers, "pst_missing");
      expect(missing.status).toBe(404);

      const deleted = await t.remove(t.author.headers, postId);
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ id: postId });

      expect(await t.feedIds(t.other.headers)).not.toContain(postId);
      expect(await t.feedIds(t.author.headers, t.generalId)).not.toContain(postId);
      const read = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/community-posts/${postId}`,
        headers: t.other.headers,
      });
      expect(read.status).toBe(404);
      const comments = await t.runtime.db
        .select({ deletedAt: schema.communityComments.deletedAt })
        .from(schema.communityComments)
        .innerJoin(
          schema.communityPosts,
          eq(schema.communityPosts.id, schema.communityComments.postId),
        )
        .where(eq(schema.communityPosts.publicId, postId));
      expect(comments).toHaveLength(1);
      expect(comments[0]?.deletedAt).not.toBeNull();

      const again = await t.remove(t.author.headers, postId);
      expect(again.status).toBe(404);
      const editDeleted = await t.patch(t.author.headers, postId, { title: "Back" });
      expect(editDeleted.status).toBe(404);
    } finally {
      await t.runtime.close();
    }
  });

  it("stops a removed or paused member from editing or deleting their posts", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Before removal");
      for (const status of ["rejected", "paused"] as const) {
        await t.runtime.db
          .update(schema.learnerMemberships)
          .set({ status })
          .where(
            and(
              eq(schema.learnerMemberships.schoolAccountId, t.author.accountId),
              eq(schema.learnerMemberships.entityType, "community"),
            ),
          );
        const edit = await t.patch(t.author.headers, postId, { title: "After removal" });
        expect(edit.status).toBe(403);
        const deleted = await t.remove(t.author.headers, postId);
        expect(deleted.status).toBe(403);
      }
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("moderators turn comments off on a post (#1047)", () => {
  const comment = (
    t: Awaited<ReturnType<typeof setup>>,
    headers: Record<string, string>,
    postId: string,
    body: { content: string; parentCommentId?: string },
  ) =>
    dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers,
      body,
    });
  const listComments = async (t: Awaited<ReturnType<typeof setup>>, postId: string) => {
    const listed = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers: t.other.headers,
    });
    expect(listed.status).toBe(200);
    return (listed.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
  };

  it("rejects members' new comments and replies while locked; moderators may still write", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Heated thread");
      const first = await comment(t, t.other.headers, postId, { content: "Before" });
      expect(first.status).toBe(201);
      const firstId = (first.body as { id: string }).id;

      // Neither the author nor another member may turn comments off.
      for (const headers of [t.author.headers, t.other.headers]) {
        const denied = await t.patch(headers, postId, { commentsLocked: true });
        expect(denied.status).toBe(403);
      }

      t.clock.set(new Date("2026-03-04T02:00:00.000Z"));
      const locked = await t.patch(t.moderator.headers, postId, { commentsLocked: true });
      expect(locked.status).toBe(200);
      // Turning comments off isn't an edit of the post.
      expect(locked.body).toMatchObject({
        commentsLocked: true,
        editedAt: null,
        updatedAt: "2026-03-04T00:00:00.000Z",
      });

      const attempts = [{ content: "After" }, { content: "Reply", parentCommentId: firstId }];
      for (const body of attempts) {
        for (const headers of [t.other.headers, t.author.headers]) {
          const rejected = await comment(t, headers, postId, body);
          expect(rejected.status).toBe(403);
          expect(rejected.body).toMatchObject({
            details: { reason: "community_post_comments_locked" },
          });
        }
      }
      // The post and its comments stay visible.
      expect(await t.feedIds(t.other.headers)).toContain(postId);
      expect(await listComments(t, postId)).toEqual([firstId]);
      const read = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/community-posts/${postId}`,
        headers: t.other.headers,
      });
      expect(read.body).toMatchObject({ commentsLocked: true, commentsCount: 1 });

      // Whoever may turn comments off may still write, e.g. a closing note:
      // a community moderator and a team member who moderates communities.
      for (const headers of [t.moderator.headers, t.teamModerator.headers]) {
        for (const body of attempts) {
          const written = await comment(t, headers, postId, body);
          expect(written.status).toBe(201);
        }
      }
      // The post stays locked for members.
      const late = await comment(t, t.other.headers, postId, { content: "Late" });
      expect(late.status).toBe(403);

      const unlocked = await t.patch(t.moderator.headers, postId, { commentsLocked: false });
      expect(unlocked.status).toBe(200);
      expect(unlocked.body).toMatchObject({ commentsLocked: false });
      const again = await comment(t, t.other.headers, postId, { content: "Again" });
      expect(again.status).toBe(201);
    } finally {
      await t.runtime.close();
    }
  });

  it("lets an admin turn comments off from the admin API", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Announcement");
      const locked = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/community-posts/${postId}`,
        headers: t.ownerHeaders,
        body: { commentsLocked: true },
      });
      expect(locked.status).toBe(200);
      expect(locked.body).toMatchObject({ commentsLocked: true, title: "Announcement" });
      const rejected = await comment(t, t.other.headers, postId, { content: "Hi" });
      expect(rejected.status).toBe(403);
      expect(rejected.body).toMatchObject({
        details: { reason: "community_post_comments_locked" },
      });
      const communityId = (locked.body as { communityId: string }).communityId;
      const listed = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/communities/${communityId}/posts`,
        headers: t.ownerHeaders,
      });
      expect(listed.status).toBe(200);
      const items = (listed.body as { items: Array<{ id: string; commentsLocked: boolean }> })
        .items;
      expect(items.find((item) => item.id === postId)).toMatchObject({
        commentsLocked: true,
      });

      // A report on the post tells the admin whether its comments are off.
      const reported = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/learner/spaces/${t.generalId}/reports`,
        headers: t.other.headers,
        body: { contentType: "post", contentId: postId, reason: "Heated" },
      });
      expect(reported.status).toBe(201);
      const reports = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/communities/${communityId}/reports`,
        headers: t.ownerHeaders,
      });
      expect(reports.status).toBe(200);
      expect((reports.body as { items: unknown[] }).items).toEqual([
        expect.objectContaining({
          contentType: "post",
          content: expect.objectContaining({ id: postId, commentsLocked: true }),
        }),
      ]);
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("comment pages keep replies with their thread", () => {
  it("pages top-level threads, opens at a linked comment, and pages back", async () => {
    const t = await setup();
    try {
      const postId = await t.createPost("Big thread");
      let minute = 0;
      const add = async (content: string, parentCommentId?: string) => {
        minute += 1;
        t.clock.set(new Date(Date.UTC(2026, 2, 4, 1, minute)));
        const created = await dispatch(t.runtime, {
          method: "POST",
          path: `/v1/learner/community-posts/${postId}/comments`,
          headers: t.other.headers,
          body: { content, ...(parentCommentId ? { parentCommentId } : {}) },
        });
        expect(created.status).toBe(201);
        return (created.body as { id: string }).id;
      };
      const c1 = await add("one");
      const c2 = await add("two");
      const c3 = await add("three");
      // Replies come later than every top-level comment but stay with c1.
      const r1 = await add("reply to one", c1);
      const rr = await add("reply to the reply", r1);

      const list = async (params: Record<string, string>) => {
        const query = new URLSearchParams(params).toString();
        const listed = await dispatch(t.runtime, {
          method: "GET",
          path: `/v1/learner/community-posts/${postId}/comments?${query}`,
          headers: t.other.headers,
        });
        expect(listed.status).toBe(200);
        const body = listed.body as {
          items: Array<{ id: string }>;
          nextCursor: string | null;
          previousCursor?: string | null;
        };
        return { ...body, ids: body.items.map((item) => item.id) };
      };

      const first = await list({ limit: "2" });
      expect(first.ids).toEqual([c1, r1, rr, c2]);
      expect(first.previousCursor).toBeNull();
      const second = await list({ limit: "2", cursor: first.nextCursor! });
      expect(second.ids).toEqual([c3]);
      expect(second.nextCursor).toBeNull();

      // A link to a reply opens its whole thread.
      expect((await list({ limit: "2", commentId: rr })).ids).toEqual([c1, r1, rr, c2]);
      // A link to a later comment starts there, and can page back.
      const linked = await list({ limit: "1", commentId: c3 });
      expect(linked.ids).toEqual([c3]);
      expect(linked.nextCursor).toBeNull();
      const earlier = await list({ limit: "1", before: linked.previousCursor! });
      expect(earlier.ids).toEqual([c2]);
      const earliest = await list({ limit: "5", before: earlier.previousCursor! });
      expect(earliest.ids).toEqual([c1, r1, rr]);
      expect(earliest.previousCursor).toBeNull();
      // An unknown comment gives the first page.
      expect((await list({ limit: "2", commentId: "cmt_missing" })).ids).toEqual([
        c1,
        r1,
        rr,
        c2,
      ]);
    } finally {
      await t.runtime.close();
    }
  });
});
