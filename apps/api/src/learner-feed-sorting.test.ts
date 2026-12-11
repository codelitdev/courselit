import { describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import {
  decodeFeedCursor,
  encodeFeedCursor,
  isNewFeedPost,
} from "./community-feed.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function settableClock(start: string): Clock & { set(at: string): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(next: string) {
      at = new Date(next);
    },
  };
}

type FeedItem = {
  id: string;
  pinned: boolean;
  lastActivityAt: string;
  isNew: boolean;
  newCommentsCount: number;
};
type FeedPage = {
  items: FeedItem[];
  nextCursor: string | null;
  lastSeenAt: string | null;
};

async function setup() {
  const clock = settableClock("2026-03-01T00:00:00.000Z");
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
  const created = await dispatch(runtime, {
    method: "POST",
    path: "/v1/spaces",
    headers: ownerHeaders,
    body: {
      name: "Showcase",
      whoCanPost: "members",
      unlocks: [{ entityType: "community", planIds: [] }],
    },
  });
  const showcaseId = (created.body as { id: string }).id;

  let memberships = 0;
  const signUpMember = async (email: string) => {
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
      id: `99999999-9999-4999-8999-${String(memberships).padStart(12, "0")}`,
      publicId: `lrm_feed_sort_${memberships}`,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: community!.publicId,
      paymentPlanId: null,
      status: "active",
      role: "post",
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    return {
      headers: { cookie: learnerCookie(signedUp), "x-school-id": world.schoolA.publicId },
    };
  };
  const alice = await signUpMember("alice@example.com");
  const bob = await signUpMember("bob@example.com");

  const post = async (
    who: { headers: Record<string, string> },
    title: string,
    at: string,
    spaceId = generalId,
  ) => {
    clock.set(at);
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${spaceId}/posts`,
      headers: who.headers,
      body: { title, content: "Body" },
    });
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const comment = async (
    who: { headers: Record<string, string> },
    postId: string,
    at: string,
  ) => {
    clock.set(at);
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers: who.headers,
      body: { content: "A comment" },
    });
    expect(response.status).toBe(201);
  };
  const react = async (who: { headers: Record<string, string> }, postId: string, emoji: string) => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/reactions`,
      headers: who.headers,
      body: { entityType: "post", entityId: postId, emoji },
    });
    expect(response.status).toBe(200);
  };
  const feed = async (
    who: { headers: Record<string, string> },
    params: Record<string, string> = {},
  ) => {
    const query = new URLSearchParams(params).toString();
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/feed${query ? `?${query}` : ""}`,
      headers: who.headers,
    });
    return response;
  };
  const feedPage = async (
    who: { headers: Record<string, string> },
    params: Record<string, string> = {},
  ) => {
    const response = await feed(who, params);
    expect(response.status).toBe(200);
    return response.body as FeedPage;
  };
  /** Every post id, page by page. */
  const allIds = async (
    who: { headers: Record<string, string> },
    params: Record<string, string>,
  ) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: FeedPage = await feedPage(who, {
        ...params,
        limit: "2",
        ...(cursor ? { cursor } : {}),
      });
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    return ids;
  };
  const markSeen = async (who: { headers: Record<string, string> }, body: object, at: string) => {
    clock.set(at);
    return dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/feed/seen",
      headers: who.headers,
      body,
    });
  };
  const pin = (postId: string) =>
    runtime.db
      .update(schema.communityPosts)
      .set({ pinned: true })
      .where(eq(schema.communityPosts.publicId, postId));
  return {
    runtime,
    clock,
    generalId,
    showcaseId,
    alice,
    bob,
    post,
    comment,
    react,
    feed,
    feedPage,
    allIds,
    markSeen,
    pin,
  };
}

describe("feed cursors", () => {
  it("round-trips and refuses a cursor from another order or a bad one", () => {
    const cursor = {
      sort: "top" as const,
      pinned: false,
      at: new Date("2026-03-01T00:00:00.000Z"),
      score: 4,
      id: "01890000-0000-7000-8000-000000000001",
    };
    const encoded = encodeFeedCursor(cursor);
    expect(decodeFeedCursor(encoded, "top")).toEqual(cursor);
    expect(decodeFeedCursor(encoded, "activity")).toBeNull();
    expect(decodeFeedCursor("pst_old_style_cursor", "activity")).toBeNull();
    expect(
      decodeFeedCursor(encodeFeedCursor({ ...cursor, sort: "newest" }), "newest"),
    ).toBeNull();
  });

  it("calls a post new only when someone else posted it after the last visit", () => {
    const since = new Date("2026-03-02T00:00:00.000Z");
    const later = new Date("2026-03-03T00:00:00.000Z");
    expect(isNewFeedPost({ createdAt: later, schoolAccountId: "b" }, "a", since)).toBe(true);
    expect(isNewFeedPost({ createdAt: later, schoolAccountId: "a" }, "a", since)).toBe(false);
    expect(isNewFeedPost({ createdAt: since, schoolAccountId: "b" }, "a", since)).toBe(false);
    expect(isNewFeedPost({ createdAt: later, schoolAccountId: "b" }, "a", null)).toBe(false);
  });
});

describe.serial("learner feed orders (#1049)", () => {
  it("orders by latest activity by default, newest on request, pinned first in both", async () => {
    const t = await setup();
    try {
      const old = await t.post(t.alice, "Old", "2026-03-01T01:00:00.000Z");
      const middle = await t.post(t.alice, "Middle", "2026-03-01T02:00:00.000Z");
      const recent = await t.post(t.bob, "Recent", "2026-03-01T03:00:00.000Z");
      const pinned = await t.post(t.bob, "Rules", "2026-03-01T00:30:00.000Z");
      await t.pin(pinned);
      await t.comment(t.bob, old, "2026-03-01T04:00:00.000Z");

      const activity = await t.feedPage(t.alice);
      expect(activity.items.map((item) => item.id)).toEqual([pinned, old, recent, middle]);
      expect(activity.items[1]!.lastActivityAt).toBe("2026-03-01T04:00:00.000Z");

      const newest = await t.feedPage(t.alice, { sort: "newest" });
      expect(newest.items.map((item) => item.id)).toEqual([pinned, recent, middle, old]);

      // Pages walk the same order without repeats or gaps.
      expect(await t.allIds(t.alice, { sort: "activity" })).toEqual([
        pinned,
        old,
        recent,
        middle,
      ]);
      expect(await t.allIds(t.alice, { sort: "newest" })).toEqual([
        pinned,
        recent,
        middle,
        old,
      ]);
      // In one space too.
      expect(await t.allIds(t.alice, { sort: "activity", spaceId: t.generalId })).toEqual([
        pinned,
        old,
        recent,
        middle,
      ]);

      // A cursor from another order is refused.
      const otherOrder = await t.feed(t.alice, {
        sort: "newest",
        limit: "2",
        cursor: (await t.feedPage(t.alice, { limit: "2" })).nextCursor!,
      });
      expect(otherOrder.status).toBe(400);
      const badSort = await t.feed(t.alice, { sort: "hot" });
      expect(badSort.status).toBe(400);
    } finally {
      await t.runtime.close();
    }
  });

  it("orders top posts by reactions plus comments within the period", async () => {
    const t = await setup();
    try {
      const ancient = await t.post(t.alice, "Ancient", "2026-03-01T01:00:00.000Z");
      await t.comment(t.bob, ancient, "2026-03-01T02:00:00.000Z");
      await t.comment(t.bob, ancient, "2026-03-01T03:00:00.000Z");
      await t.comment(t.bob, ancient, "2026-03-01T04:00:00.000Z");
      await t.react(t.bob, ancient, "🎉");
      // Posted long before the week this test looks at.
      await t.runtime.db
        .update(schema.communityPosts)
        .set({ createdAt: new Date("2026-01-01T00:00:00.000Z") })
        .where(eq(schema.communityPosts.publicId, ancient));
      const quiet = await t.post(t.alice, "Quiet", "2026-03-02T00:00:00.000Z");
      const liked = await t.post(t.alice, "Liked", "2026-03-03T00:00:00.000Z");
      const busy = await t.post(t.alice, "Busy", "2026-03-04T00:00:00.000Z");
      const tied = await t.post(t.alice, "Tied", "2026-03-04T01:00:00.000Z");
      await t.react(t.bob, liked, "👍");
      await t.comment(t.bob, busy, "2026-03-04T02:00:00.000Z");
      await t.react(t.bob, busy, "👍");
      await t.react(t.alice, busy, "🎉");
      await t.react(t.bob, tied, "👍");
      t.clock.set("2026-03-05T00:00:00.000Z");

      const week = await t.allIds(t.alice, { sort: "top" });
      // Busy 3; Tied and Liked 1 each, newer first; Quiet 0. Ancient (4) is too old.
      expect(week).toEqual([busy, tied, liked, quiet]);
      const all = await t.allIds(t.alice, { sort: "top", period: "all" });
      expect(all).toEqual([ancient, busy, tied, liked, quiet]);

      // A pinned post stays on top, however old.
      await t.pin(ancient);
      const pinned = await t.allIds(t.alice, { sort: "top", period: "week" });
      expect(pinned).toEqual([ancient, busy, tied, liked, quiet]);
    } finally {
      await t.runtime.close();
    }
  });

  it("marks posts and comments new since the learner's last visit to that feed", async () => {
    const t = await setup();
    try {
      const before = await t.post(t.bob, "Before", "2026-03-01T01:00:00.000Z");
      const first = await t.feedPage(t.alice);
      expect(first.lastSeenAt).toBeNull();
      expect(first.items.every((item) => !item.isNew && item.newCommentsCount === 0)).toBe(
        true,
      );

      const seen = await t.markSeen(t.alice, {}, "2026-03-01T02:00:00.000Z");
      expect(seen.status).toBe(200);
      expect(seen.body).toEqual({ seenAt: "2026-03-01T02:00:00.000Z" });

      const after = await t.post(t.bob, "After", "2026-03-01T03:00:00.000Z");
      const mine = await t.post(t.alice, "Mine", "2026-03-01T03:30:00.000Z");
      await t.comment(t.bob, before, "2026-03-01T04:00:00.000Z");
      await t.comment(t.bob, before, "2026-03-01T04:10:00.000Z");
      await t.comment(t.alice, before, "2026-03-01T04:20:00.000Z");

      const home = await t.feedPage(t.alice);
      expect(home.lastSeenAt).toBe("2026-03-01T02:00:00.000Z");
      const byId = new Map(home.items.map((item) => [item.id, item]));
      expect(byId.get(after)).toMatchObject({ isNew: true, newCommentsCount: 0 });
      expect(byId.get(mine)).toMatchObject({ isNew: false });
      expect(byId.get(before)).toMatchObject({ isNew: false, newCommentsCount: 2 });

      // A space's feed keeps its own last visit: none yet.
      const space = await t.feedPage(t.alice, { spaceId: t.generalId });
      expect(space.lastSeenAt).toBeNull();

      // `since` holds the indicators after a new visit is recorded.
      await t.markSeen(t.alice, {}, "2026-03-01T05:00:00.000Z");
      expect((await t.feedPage(t.alice)).items.some((item) => item.isNew)).toBe(false);
      const held = await t.feedPage(t.alice, {
        sort: "newest",
        since: "2026-03-01T02:00:00.000Z",
      });
      expect(held.items.find((item) => item.id === after)?.isNew).toBe(true);

      // Marking a space seen needs a space the learner can open.
      const spaceSeen = await t.markSeen(
        t.alice,
        { spaceId: t.showcaseId },
        "2026-03-01T06:00:00.000Z",
      );
      expect(spaceSeen.status).toBe(200);
      expect((await t.feedPage(t.alice, { spaceId: t.showcaseId })).lastSeenAt).toBe(
        "2026-03-01T06:00:00.000Z",
      );
      const missing = await t.markSeen(
        t.alice,
        { spaceId: "spc_missing" },
        "2026-03-01T06:00:00.000Z",
      );
      expect(missing.status).toBe(404);
      const rows = await t.runtime.db.select().from(schema.spaceFeedVisits);
      expect(rows).toHaveLength(2);
    } finally {
      await t.runtime.close();
    }
  });
});
