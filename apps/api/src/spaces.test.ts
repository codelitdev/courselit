import { DEFAULT_SPACE_ICON, SPACE_ICONS } from "@courselit/api-contract/space-icons";
import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import { dispatch } from "./test-learner-auth.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { accessibleSpaceIds, courseDiscussionReach } from "./space-access.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

describe("course discussion reach", () => {
  it("opens to learners only while the course is published with discussions on", () => {
    const reach = (discussions: boolean, status: "draft" | "published") =>
      courseDiscussionReach({ discussions, status });
    expect(reach(true, "published")).toEqual({ learners: true, team: true });
    expect(reach(true, "draft")).toEqual({ learners: false, team: true });
    expect(reach(false, "published")).toEqual({ learners: false, team: false });
    expect(reach(false, "draft")).toEqual({ learners: false, team: false });
  });
});

describe.serial("school spaces and included products", () => {
  it("provisions one community and a General space, enforces last-space delete, follow, feed, and included unlock matching", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };

    const communities = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    expect(communities).toHaveLength(1);
    await runtime.db.insert(schema.storefrontPlans).values({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      publicId: "pln_test_community",
      schoolId: world.schoolA.id,
      entityType: "community",
      entityId: communities[0]!.publicId,
      name: "Community access",
      description: "",
      includedProducts: [],
      providerProductId: null,
      kind: "free",
      oneTimeAmount: null,
      emiAmount: null,
      emiTotalInstallments: null,
      subscriptionMonthlyAmount: null,
      subscriptionYearlyAmount: null,
      amountMinor: 0,
      billingInterval: null,
      installmentCount: null,
      status: "active",
      isDefault: true,
      createdBy: world.owner.id,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });

    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/spaces",
      headers: adminHeaders,
    });
    expect(listed.status).toBe(200);
    const spaces = (
      listed.body as { items: Array<{ id: string; name: string; follow: boolean }> }
    ).items;
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({ name: "General", follow: true });
    const generalId = spaces[0]!.id;

    const lastDelete = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/spaces/${generalId}`,
      headers: adminHeaders,
      body: {},
    });
    expect(lastDelete.status).toBe(400);
    expect(lastDelete.body).toMatchObject({
      code: "validation_failed",
      details: { reason: "last_space" },
    });

    // A school has one community: there is no collection, so its address is
    // refused like any other the API doesn't have (#1337).
    for (const path of ["/v1/communities", "/v1/no-such-address"]) {
      const gone = await dispatch(runtime, { method: "GET", path, headers: adminHeaders });
      expect(gone.status).toBe(403);
    }

    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { kind: "course", title: "Community perk" },
    });
    expect(created.status).toBe(201);
    const productId = (created.body as { id: string }).id;

    await ensureLiveLesson(runtime, productId);
    const publishWithout = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { status: "published" },
    });
    expect(publishWithout.status).toBe(400);
    expect(publishWithout.body).toMatchObject({
      details: { reason: "payment_plan_required" },
    });

    // A product a community plan includes needs no plan of its own.
    await runtime.db
      .update(schema.storefrontPlans)
      .set({ includesAllProducts: true })
      .where(eq(schema.storefrontPlans.publicId, "pln_test_community"));
    await ensureLiveLesson(runtime, productId);
    const published = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: {
        discussions: true,
        status: "published",
      },
    });
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ status: "published" });
    expect(published.body).not.toHaveProperty("includedWithCommunity");

    const productPlan = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/plans`,
      headers: adminHeaders,
      body: { name: "One-off", kind: "one_time", oneTimeAmount: 2000 },
    });
    expect(productPlan.status).toBe(201);
    const productPlanId = (productPlan.body as { id: string }).id;

    const restricted = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers: adminHeaders,
      body: {
        name: "Buyers only",
        unlocks: [
          { entityType: "product", entityId: productId, planIds: [productPlanId] },
        ],
      },
    });
    expect(restricted.status).toBe(201);
    const restrictedId = (restricted.body as { id: string }).id;

    const openProductSpace = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers: adminHeaders,
      body: {
        name: "All product members",
        unlocks: [{ entityType: "product", entityId: productId, planIds: [] }],
      },
    });
    expect(openProductSpace.status).toBe(201);
    const openProductSpaceId = (openProductSpace.body as { id: string }).id;

    const learner = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "space-learner@example.com",
        password: "learner-password-1",
        name: "Space Learner",
      },
    });
    expect(learner.status).toBe(201);
    const learnerHeaders = {
      cookie: learnerCookie(learner),
      "x-school-id": world.schoolA.publicId,
    };

    const directJoin = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${communities[0]!.publicId}/join`,
      headers: learnerHeaders,
      body: { joiningReason: "" },
    });
    expect(directJoin.status).toBe(404);

    const account = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "space-learner@example.com"));
    const community = communities[0]!;
    await runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.id, community.id));
    const joined = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community.publicId}/checkout`,
      headers: { ...learnerHeaders, "idempotency-key": "space-community-join" },
      body: { planId: "pln_test_community", joiningReason: "" },
    });
    expect(joined.status).toBe(201);
    const [joinedMembership] = await runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolAccountId, account[0]!.id),
          eq(schema.learnerMemberships.entityType, "community"),
        ),
      );
    expect(joinedMembership).toMatchObject({
      entityType: "community",
      entityId: community.publicId,
      paymentPlanId: "pln_test_community",
      status: "active",
      role: "post",
    });
    // The all-products plan gave the joiner the published product.
    const [includedRow] = await runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolAccountId, account[0]!.id),
          eq(schema.learnerMemberships.entityId, productId),
        ),
      );
    expect(includedRow).toMatchObject({
      paymentPlanId: "pln_test_community",
      status: "active",
      isIncludedInPlan: true,
      parentMembershipId: joinedMembership!.id,
    });

    const learnerProduct = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
      headers: learnerHeaders,
    });
    expect(learnerProduct.status).toBe(200);
    expect(learnerProduct.body).toMatchObject({
      discussions: true,
      discussionSpaceId: expect.stringMatching(/^spc_/),
    });

    const learnerSpaces = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/spaces",
      headers: learnerHeaders,
    });
    expect(learnerSpaces.status).toBe(200);
    const learnerSpaceIds = (
      learnerSpaces.body as { items: Array<{ id: string; name: string }> }
    ).items.map((item) => item.id);
    expect(learnerSpaceIds).toContain(generalId);
    expect(learnerSpaceIds).toContain(openProductSpaceId);
    expect(learnerSpaceIds).not.toContain(restrictedId);

    const hiddenFeed = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/feed?spaceId=${restrictedId}`,
      headers: learnerHeaders,
    });
    expect(hiddenFeed.status).toBe(404);

    const follow = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/learner/spaces/${generalId}/follow`,
      headers: learnerHeaders,
    });
    expect(follow.status).toBe(200);
    expect(follow.body).toEqual({ followed: true });
    const followAgain = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/learner/spaces/${generalId}/follow`,
      headers: learnerHeaders,
    });
    expect(followAgain.status).toBe(200);

    const posted = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${generalId}/posts`,
      headers: learnerHeaders,
      body: { title: "Hello space", content: "First post" },
    });
    expect(posted.status).toBe(201);
    const postedId = (posted.body as { id: string }).id;
    const [postedRow] = await runtime.db
      .select({ id: schema.communityPosts.id })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.publicId, postedId))
      .limit(1);
    expect(postedRow).toBeDefined();
    await runtime.db.insert(schema.communityComments).values({
      id: "77777777-7777-4777-8777-777777777777",
      publicId: "cmt_space_post",
      schoolId: world.schoolA.id,
      communityId: community.id,
      postId: postedRow!.id,
      parentCommentId: null,
      schoolAccountId: account[0]!.id,
      content: "This comment moves with its post.",
      deletedAt: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const mediaId = "55555555-5555-4555-8555-555555555555";
    await runtime.db.insert(schema.media).values({
      id: mediaId,
      publicId: "med_space_post",
      schoolId: world.schoolA.id,
      mediaLitId: "media-lit-space-post",
      canonicalUrl: "https://media.example.com/space-post.jpg",
      fileName: "space-post.jpg",
      mimeType: "image/jpeg",
      byteSize: 1_024,
      kind: "image",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await runtime.db.insert(schema.mediaReferences).values({
      id: "66666666-6666-4666-8666-666666666666",
      schoolId: world.schoolA.id,
      mediaId,
      resourceType: "community_content",
      resourceInternalId: postedRow!.id,
      resourcePublicId: postedId,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const postedAgain = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${generalId}/posts`,
      headers: learnerHeaders,
      body: { title: "Second space", content: "Second post" },
    });
    expect(postedAgain.status).toBe(201);
    const postedAgainId = (postedAgain.body as { id: string }).id;

    await runtime.db
      .update(schema.communities)
      .set({
        banner:
          '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Welcome to the school community."}]}]}',
      })
      .where(eq(schema.communities.id, community.id));

    const feed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/feed?limit=1",
      headers: learnerHeaders,
    });
    expect(feed.status).toBe(200);
    const feedBody = feed.body as {
      items: Array<{ id: string; title: string }>;
      nextCursor: string | null;
      banner: string;
    };
    expect(feedBody.items).toHaveLength(1);
    expect(feedBody.nextCursor).toBeTruthy();
    expect(feedBody.banner).toContain("Welcome to the school community.");
    const postDetail = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/spaces/${generalId}/posts/${postedAgainId}`,
      headers: learnerHeaders,
    });
    expect(postDetail.status).toBe(200);
    expect(postDetail.body).toMatchObject({
      id: postedAgainId,
      space: { id: generalId },
    });

    const page2 = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/feed?limit=1&cursor=${encodeURIComponent(feedBody.nextCursor!)}`,
      headers: learnerHeaders,
    });
    expect(page2.status).toBe(200);
    const page2Body = page2.body as { items: Array<{ id: string; title: string }> };
    expect(page2Body.items).toHaveLength(1);
    expect(page2Body.items[0]!.id).not.toBe(feedBody.items[0]!.id);
    expect(["Hello space", "Second space"]).toContain(feedBody.items[0]!.title);
    expect(["Hello space", "Second space"]).toContain(page2Body.items[0]!.title);

    const productOnlyLearner = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "space-product-only@example.com",
        password: "learner-password-2",
        name: "Product Only Learner",
      },
    });
    expect(productOnlyLearner.status).toBe(201);
    const productOnlyHeaders = {
      cookie: learnerCookie(productOnlyLearner),
      "x-school-id": world.schoolA.publicId,
    };
    const [productOnlyAccount] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "space-product-only@example.com"));
    await runtime.db.insert(schema.learnerMemberships).values({
      id: "88888888-8888-4888-8888-888888888888",
      publicId: "lrm_test_product_only",
      schoolId: world.schoolA.id,
      schoolAccountId: productOnlyAccount!.id,
      entityType: "product",
      entityId: productId,
      paymentPlanId: "complan_fake",
      status: "active",
      role: null,
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const productOnlyPost = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${openProductSpaceId}/posts`,
      headers: productOnlyHeaders,
      body: { title: "Product discussion", content: "A product member can post." },
    });
    expect(productOnlyPost.status).toBe(201);
    const productOnlyPostId = (productOnlyPost.body as { id: string }).id;
    const productOnlyComments = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/community-posts/${productOnlyPostId}/comments`,
      headers: productOnlyHeaders,
    });
    expect(productOnlyComments.status).toBe(200);
    // Learners never see an author's email; the school's team does (#1038).
    for (const item of feedBody.items as unknown as Array<{
      author: { email: string | null } | null;
    }>) {
      expect(item.author).not.toBeNull();
      expect(item.author!.email).toBeNull();
    }
    expect(
      (postDetail.body as { author: { email: string | null } | null }).author?.email,
    ).toBeNull();
    type CommentList = { items: Array<{ author: { email: string | null } | null }> };
    const adminComments = await dispatch(runtime, {
      method: "GET",
      path: `/v1/community-posts/${postedId}/comments`,
      headers: adminHeaders,
    });
    expect(adminComments.status).toBe(200);
    expect((adminComments.body as CommentList).items[0]?.author?.email).toBe(
      "space-learner@example.com",
    );
    const learnerComments = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/community-posts/${postedId}/comments`,
      headers: learnerHeaders,
    });
    expect(learnerComments.status).toBe(200);
    expect((learnerComments.body as CommentList).items[0]?.author?.email).toBeNull();
    const productOnlyComment = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${productOnlyPostId}/comments`,
      headers: productOnlyHeaders,
      body: { content: "A product member can comment." },
    });
    expect(productOnlyComment.status).toBe(201);
    const productOnlyReply = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${productOnlyPostId}/comments`,
      headers: productOnlyHeaders,
      body: {
        content: "A product member can reply to a reply.",
        parentCommentId: (productOnlyComment.body as { id: string }).id,
      },
    });
    expect(productOnlyReply.status).toBe(201);

    const reports = await dispatch(runtime, {
      method: "GET",
      path: "/v1/spaces/reports",
      headers: adminHeaders,
    });
    expect(reports.status).toBe(200);
    expect(reports.body).toMatchObject({ items: [] });

    const publicList = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/communities`,
      headers: {},
    });
    expect(publicList.status).toBe(404);

    const deleted = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/spaces/${generalId}`,
      headers: adminHeaders,
      body: { destinationSpaceId: openProductSpaceId },
    });
    expect(deleted.status).toBe(200);
    const [destinationSpace] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, openProductSpaceId))
      .limit(1);
    const [movedPost] = await runtime.db
      .select({ spaceId: schema.communityPosts.spaceId })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.publicId, postedId))
      .limit(1);
    expect(movedPost?.spaceId).toBe(destinationSpace!.id);
    expect(
      await runtime.db
        .select({ id: schema.communityComments.id })
        .from(schema.communityComments)
        .where(eq(schema.communityComments.postId, postedRow!.id)),
    ).toHaveLength(1);
    expect(
      await runtime.db
        .select({ id: schema.mediaReferences.id })
        .from(schema.mediaReferences)
        .where(eq(schema.mediaReferences.resourceInternalId, postedRow!.id)),
    ).toHaveLength(1);
    expect(
      await runtime.db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(eq(schema.media.id, mediaId)),
    ).toHaveLength(1);

    await runtime.close();
  });
  it("shows spaces only while their community or course discussions are on, and keeps course spaces with the course", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    expect(community?.enabled).toBe(false);

    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { kind: "course", title: "Watercolours" },
    });
    expect(created.status).toBe(201);
    const productId = (created.body as { id: string }).id;
    const plan = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/plans`,
      headers: adminHeaders,
      body: { name: "One-off", kind: "one_time", oneTimeAmount: 2000 },
    });
    expect(plan.status).toBe(201);
    await ensureLiveLesson(runtime, productId);
    const published = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { discussions: true, status: "published" },
    });
    expect(published.status).toBe(200);

    const adminSpaces = async () => {
      const listed = await dispatch(runtime, {
        method: "GET",
        path: "/v1/spaces",
        headers: adminHeaders,
      });
      expect(listed.status).toBe(200);
      return (listed.body as { items: Array<{ id: string; name: string }> }).items;
    };
    // The Spaces screen lists only the community's spaces.
    const spaces = await adminSpaces();
    expect(spaces.map((space) => space.name)).toEqual(["General"]);
    const general = spaces[0]!;
    const [courseRow] = await runtime.db
      .select({ publicId: schema.spaces.publicId, name: schema.spaces.name })
      .from(schema.spaces)
      .innerJoin(schema.products, eq(schema.products.discussionSpaceId, schema.spaces.id))
      .where(eq(schema.products.publicId, productId));
    expect(courseRow?.name).toBe("Watercolours");
    const course = { id: courseRow!.publicId };

    const learner = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "course-buyer@example.com",
        password: "learner-password-1",
        name: "Course Buyer",
      },
    });
    expect(learner.status).toBe(201);
    const learnerHeaders = {
      cookie: learnerCookie(learner),
      "x-school-id": world.schoolA.publicId,
    };
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "course-buyer@example.com"));
    for (const [id, entityType, entityId] of [
      ["55555555-5555-4555-8555-555555555551", "product", productId],
      ["55555555-5555-4555-8555-555555555552", "community", community!.publicId],
    ] as const) {
      await runtime.db.insert(schema.learnerMemberships).values({
        id,
        publicId: `lrm_${id.slice(-4)}`,
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        entityType,
        entityId,
        paymentPlanId: null,
        status: "active",
        role: entityType === "community" ? "post" : null,
        isIncludedInPlan: false,
        parentMembershipId: null,
        joiningReason: "",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    }
    const learnerSpaceIds = async () => {
      const listed = await dispatch(runtime, {
        method: "GET",
        path: "/v1/learner/spaces",
        headers: learnerHeaders,
      });
      expect(listed.status).toBe(200);
      return (listed.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
    };

    // The community is not launched, so its General space stays hidden even
    // from a member; the course's discussions are on.
    expect(await learnerSpaceIds()).toEqual([course.id]);

    const discussionsOff = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { discussions: false },
    });
    expect(discussionsOff.status).toBe(200);
    expect(await learnerSpaceIds()).toEqual([]);
    const hiddenFeed = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/feed?spaceId=${course.id}`,
      headers: learnerHeaders,
    });
    expect(hiddenFeed.status).toBe(404);

    // Turning discussions back on brings back the same space.
    const discussionsOn = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { discussions: true },
    });
    expect(discussionsOn.status).toBe(200);
    await runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.id, community!.id));
    expect((await learnerSpaceIds()).sort()).toEqual([course.id, general.id].sort());
    // Each space says which course it is the discussion of, if any.
    const owners = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/spaces",
      headers: learnerHeaders,
    });
    expect(
      Object.fromEntries(
        (owners.body as { items: Array<{ id: string; productId: string | null }> }).items.map(
          (item) => [item.id, item.productId],
        ),
      ),
    ).toEqual({ [course.id]: productId, [general.id]: null });

    // Taking the course offline closes its discussion to learners, wherever
    // its posts show; the team keeps it, and going live again reopens it.
    const learnerCall = async (method: "GET" | "POST", path: string, body?: unknown) =>
      dispatch(runtime, { method, path, headers: learnerHeaders, body });
    const coursePost = await learnerCall("POST", `/v1/learner/spaces/${course.id}/posts`, {
      title: "Granulation question",
      content: "Which paper?",
    });
    expect(coursePost.status).toBe(201);
    const coursePostId = (coursePost.body as { id: string }).id;
    const learnerSees = async () => {
      const post = { title: "Another", content: "One more" };
      const comment = { content: "A comment" };
      const [feed, search, posted, commented, read] = [
        await learnerCall("GET", "/v1/learner/feed"),
        await learnerCall("GET", "/v1/learner/feed/search?q=granulation"),
        await learnerCall("POST", `/v1/learner/spaces/${course.id}/posts`, post),
        await learnerCall("POST", `/v1/learner/community-posts/${coursePostId}/comments`, comment),
        await learnerCall("GET", `/v1/learner/feed?spaceId=${course.id}`),
      ];
      const has = (response: { body?: unknown }) =>
        JSON.stringify(response.body).includes(coursePostId);
      return {
        feed: has(feed),
        search: has(search),
        post: posted.status,
        comment: commented.status,
        space: read.status,
      };
    };
    const [owner] = await runtime.db
      .select({ id: schema.memberships.schoolAccountId })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.schoolId, world.schoolA.id),
          eq(schema.memberships.isOwner, true),
        ),
      );
    const [courseSpace] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, course.id));
    const setStatus = async (status: "draft" | "published") => {
      const response = await dispatch(runtime, {
        method: "PATCH",
        path: `/v1/products/${productId}`,
        headers: adminHeaders,
        body: { status },
      });
      expect(response.status).toBe(200);
    };
    const open = { feed: true, search: true, post: 201, comment: 201, space: 200 };
    expect(await learnerSees()).toEqual(open);
    await setStatus("draft");
    expect(await learnerSpaceIds()).toEqual([general.id]);
    expect(await learnerSees()).toEqual({
      feed: false,
      search: false,
      post: 404,
      comment: 403,
      space: 404,
    });
    expect(
      (await accessibleSpaceIds(runtime.db, world.schoolA.id, owner!.id!, "email")).has(
        courseSpace!.id,
      ),
    ).toBe(true);
    const teamPost = await dispatch(runtime, {
      method: "POST",
      path: `/v1/spaces/${course.id}/posts`,
      headers: adminHeaders,
      body: { title: "Back soon", content: "The course is being updated" },
    });
    expect(teamPost.status).toBe(201);
    await setStatus("published");
    expect(await learnerSees()).toEqual(open);

    // The course's space is not the Spaces screen's to read, edit or delete.
    for (const request of [
      { method: "GET" as const, body: undefined },
      { method: "PATCH" as const, body: { whoCanPost: "admin" } },
      { method: "DELETE" as const, body: {} },
    ]) {
      const response = await dispatch(runtime, {
        ...request,
        path: `/v1/spaces/${course.id}`,
        headers: adminHeaders,
      });
      expect(response.status).toBe(404);
    }

    // Its name follows the course title.
    const renamed = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { title: "Watercolour basics" },
    });
    expect(renamed.status).toBe(200);
    const [renamedSpace] = await runtime.db
      .select({ name: schema.spaces.name })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, course.id));
    expect(renamedSpace?.name).toBe("Watercolour basics");

    // A community space with posts can only hand them to another community space.
    const extra = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers: adminHeaders,
      body: { name: "Show and tell", unlocks: [{ entityType: "community", planIds: [] }] },
    });
    expect(extra.status).toBe(201);
    const extraId = (extra.body as { id: string }).id;
    const posted = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${extraId}/posts`,
      headers: learnerHeaders,
      body: { title: "My first painting", content: "Feedback welcome" },
    });
    expect(posted.status).toBe(201);
    const intoCourse = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/spaces/${extraId}`,
      headers: adminHeaders,
      body: { destinationSpaceId: course.id },
    });
    expect(intoCourse.status).toBe(404);
    const intoGeneral = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/spaces/${extraId}`,
      headers: adminHeaders,
      body: { destinationSpaceId: general.id },
    });
    expect(intoGeneral.status).toBe(200);

    // General is now the only community space, so it cannot go either.
    const lastCommunitySpace = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/spaces/${general.id}`,
      headers: adminHeaders,
      body: {},
    });
    expect(lastCommunitySpace.status).toBe(400);
    expect(lastCommunitySpace.body).toMatchObject({ details: { reason: "last_space" } });
    await runtime.close();
  });

  it("opens course discussions to product managers and community spaces to moderators on the team", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { kind: "course", title: "Watercolours" },
    });
    expect(created.status).toBe(201);
    const productId = (created.body as { id: string }).id;
    const enabled = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { discussions: true },
    });
    expect(enabled.status).toBe(200);
    const [courseRow] = await runtime.db
      .select({ publicId: schema.spaces.publicId })
      .from(schema.spaces)
      .innerJoin(schema.products, eq(schema.products.discussionSpaceId, schema.spaces.id))
      .where(eq(schema.products.publicId, productId));

    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "team-moderator@example.com",
        password: "learner-password-1",
        name: "Team Moderator",
      },
    });
    expect(signedUp.status).toBe(201);
    const headers = {
      cookie: learnerCookie(signedUp),
      "x-school-id": world.schoolA.publicId,
    };
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "team-moderator@example.com"));
    const spaceIds = async () => {
      const listed = await dispatch(runtime, {
        method: "GET",
        path: "/v1/learner/spaces",
        headers,
      });
      expect(listed.status).toBe(200);
      return (listed.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
    };
    expect(await spaceIds()).toEqual([]);

    await runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    const [general] = await runtime.db
      .select({ publicId: schema.spaces.publicId })
      .from(schema.spaces)
      .where(and(eq(schema.spaces.schoolId, world.schoolA.id), eq(schema.spaces.name, "General")));
    expect(await spaceIds()).toEqual([]);

    const grant = async (permissions: string[]) => {
      await runtime.db.delete(schema.memberships).where(eq(schema.memberships.schoolAccountId, account!.id));
      await runtime.db.insert(schema.memberships).values({
        id: "66666666-6666-4666-8666-666666666661",
        publicId: "mem_team_member",
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        isOwner: false,
        permissions,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    };
    // Managing products opens their discussions, not the community.
    await grant(["products:write"]);
    expect(await spaceIds()).toEqual([courseRow!.publicId]);
    const posted = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${courseRow!.publicId}/posts`,
      headers,
      body: { title: "Welcome", content: "Ask anything here." },
    });
    expect(posted.status).toBe(201);
    const welcomeId = (posted.body as { id: string }).id;

    // A buyer posts in the course and reports the team member's post.
    // Learners reach the discussion once the course is live.
    await runtime.db
      .update(schema.products)
      .set({ status: "published" })
      .where(eq(schema.products.publicId, productId));
    const buyerSignUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "course-buyer@example.com",
        password: "learner-password-1",
        name: "Course Buyer",
      },
    });
    expect(buyerSignUp.status).toBe(201);
    const buyerHeaders = {
      cookie: learnerCookie(buyerSignUp),
      "x-school-id": world.schoolA.publicId,
    };
    const [buyer] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "course-buyer@example.com"));
    await runtime.db.insert(schema.learnerMemberships).values({
      id: "55555555-5555-4555-8555-555555555561",
      publicId: "lrm_buyer",
      schoolId: world.schoolA.id,
      schoolAccountId: buyer!.id,
      entityType: "product",
      entityId: productId,
      paymentPlanId: null,
      status: "active",
      role: null,
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const buyerPost = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${courseRow!.publicId}/posts`,
      headers: buyerHeaders,
      body: { title: "Spam", content: "Buy my thing." },
    });
    expect(buyerPost.status).toBe(201);
    const spamId = (buyerPost.body as { id: string }).id;
    const reported = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${courseRow!.publicId}/reports`,
      headers: buyerHeaders,
      body: { contentType: "post", contentId: welcomeId, reason: "Off topic" },
    });
    expect(reported.status).toBe(201);
    // Reporting it again is a conflict, not a server error (#1041).
    const reportedAgain = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${courseRow!.publicId}/reports`,
      headers: buyerHeaders,
      body: { contentType: "post", contentId: welcomeId, reason: "Still off topic" },
    });
    expect(reportedAgain.status).toBe(409);
    expect(reportedAgain.body).toMatchObject({ details: { reason: "report_exists" } });

    // The report is handled from the course, not from the community.
    const courseReports = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${productId}/discussion-reports`,
      headers: adminHeaders,
    });
    expect(courseReports.status).toBe(200);
    expect((courseReports.body as { items: unknown[] }).items).toHaveLength(1);
    const [communityRow] = await runtime.db
      .select({ publicId: schema.communities.publicId })
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    const communityReports = await dispatch(runtime, {
      method: "GET",
      path: `/v1/communities/${communityRow!.publicId}/reports`,
      headers: adminHeaders,
    });
    expect(communityReports.status).toBe(200);
    expect((communityReports.body as { items: unknown[] }).items).toHaveLength(0);

    // The product manager may remove the buyer's post; the buyer may not moderate.
    const canModerate = async (requestHeaders: Record<string, string>) => {
      const post = await dispatch(runtime, {
        method: "GET",
        path: `/v1/learner/spaces/${courseRow!.publicId}/posts/${spamId}`,
        headers: requestHeaders,
      });
      expect(post.status).toBe(200);
      return (post.body as { canModerate?: boolean }).canModerate;
    };
    expect(await canModerate(buyerHeaders)).toBe(false);
    expect(await canModerate(headers)).toBe(true);

    // Authors edit their posts; only moderators pin them, as on main.
    const editPost = (requestHeaders: Record<string, string>, body: object) =>
      dispatch(runtime, {
        method: "PATCH",
        path: `/v1/learner/community-posts/${spamId}`,
        headers: requestHeaders,
        body,
      });
    expect((await editPost(buyerHeaders, { pinned: true })).status).toBe(403);
    // Saving without a change doesn't mark the post edited.
    const unchanged = await editPost(buyerHeaders, { title: "Spam" });
    expect(unchanged.status).toBe(200);
    expect((unchanged.body as { editedAt: string | null }).editedAt).toBeNull();
    const edited = await editPost(buyerHeaders, { title: "Spam, edited" });
    expect(edited.status).toBe(200);
    const postEditedAt = (edited.body as { editedAt: string | null }).editedAt;
    expect(postEditedAt).toEqual(expect.any(String));
    // Back-date the post so a pin that touched the date would show.
    const editedAt = "2026-01-01T00:00:00.000Z";
    await runtime.db
      .update(schema.communityPosts)
      .set({ updatedAt: new Date(editedAt) })
      .where(eq(schema.communityPosts.publicId, spamId));
    expect((await editPost(headers, { title: "Not yours" })).status).toBe(403);
    expect(
      (await editPost(headers, { title: "Not yours", pinned: true })).status,
    ).toBe(403);
    const pinned = await editPost(headers, { pinned: true });
    expect(pinned.status).toBe(200);
    expect(pinned.body).toMatchObject({ pinned: true, title: "Spam, edited" });
    // Pinning isn't an edit, so the post keeps its date.
    expect((pinned.body as { updatedAt: string }).updatedAt).toBe(editedAt);
    expect((pinned.body as { editedAt: string | null }).editedAt).toBe(postEditedAt);
    expect((await editPost(headers, { pinned: false })).body).toMatchObject({
      pinned: false,
    });

    // A comment's author edits it; nobody else can, moderators included.
    const commentContent = (text: string) =>
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      });
    const commented = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${spamId}/comments`,
      headers: buyerHeaders,
      body: { content: commentContent("First take") },
    });
    expect(commented.status).toBe(201);
    expect((commented.body as { editedAt: string | null }).editedAt).toBeNull();
    const commentId = (commented.body as { id: string }).id;
    const editComment = (requestHeaders: Record<string, string>, text: string) =>
      dispatch(runtime, {
        method: "PATCH",
        path: `/v1/learner/community-comments/${commentId}`,
        headers: requestHeaders,
        body: { content: commentContent(text) },
      });
    const editedComment = await editComment(buyerHeaders, "Second take");
    expect(editedComment.status).toBe(200);
    expect((editedComment.body as { content: string }).content).toContain("Second take");
    expect((editedComment.body as { editedAt: string | null }).editedAt).toEqual(
      expect.any(String),
    );
    expect((await editComment(headers, "Not yours")).status).toBe(403);

    // A deleted comment stays as a placeholder only while live replies hang under it.
    const comment = (text: string, parentCommentId?: string) =>
      dispatch(runtime, {
        method: "POST",
        path: `/v1/learner/community-posts/${spamId}/comments`,
        headers: buyerHeaders,
        body: { content: commentContent(text), parentCommentId },
      }).then((response) => (response.body as { id: string }).id);
    const deleteComment = (id: string) =>
      dispatch(runtime, {
        method: "DELETE",
        path: `/v1/learner/community-comments/${id}`,
        headers: buyerHeaders,
      });
    // The test clock gives every comment the same timestamp, so compare as a set.
    const thread = async () => {
      const listed = await dispatch(runtime, {
        method: "GET",
        path: `/v1/learner/community-posts/${spamId}/comments`,
        headers: buyerHeaders,
      });
      expect(listed.status).toBe(200);
      const items = (listed.body as { items: { id: string; deletedAt: string | null }[] })
        .items;
      return Object.fromEntries(
        items.map((item) => [item.id, item.deletedAt === null ? "live" : "deleted"]),
      );
    };
    const leaf = await comment("Nobody answers this");
    const reply = await comment("An answer", commentId);
    const nested = await comment("A follow-up", reply);
    expect((await deleteComment(leaf)).status).toBe(200);
    expect((await deleteComment(commentId)).status).toBe(200);
    expect((await deleteComment(reply)).status).toBe(200);
    expect(await thread()).toEqual({
      [commentId]: "deleted",
      [reply]: "deleted",
      [nested]: "live",
    });
    expect((await deleteComment(nested)).status).toBe(200);
    expect(await thread()).toEqual({});

    const removed = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/learner/community-posts/${spamId}`,
      headers,
    });
    expect(removed.status).toBe(200);

    // Moderating the community opens its spaces, not the courses'.
    await grant(["communities:moderate"]);
    expect(await spaceIds()).toEqual([general!.publicId]);
    expect(posted.status).toBe(201);
    await runtime.close();
  });

  it("keeps a space's icon to the shared icon list", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const call = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });

      // No icon given: the default.
      const plain = await call("POST", "/v1/spaces", { name: "Plain" });
      expect(plain.status).toBe(201);
      expect(plain.body).toMatchObject({ logo: DEFAULT_SPACE_ICON });
      const spaceId = (plain.body as { id: string }).id;

      const announcements = await call("POST", "/v1/spaces", {
        name: "Announcements",
        logo: "Megaphone",
      });
      expect(announcements.body).toMatchObject({ logo: "Megaphone" });

      // Names outside the list are refused, on create and on update.
      for (const logo of ["NotAnIcon", "Skull", "megaphone"]) {
        const refused = await call("POST", "/v1/spaces", { name: "Odd", logo });
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({ details: { reason: "invalid_logo" } });
      }
      const badUpdate = await call("PATCH", `/v1/spaces/${spaceId}`, { logo: "Skull" });
      expect(badUpdate.status).toBe(400);

      const updated = await call("PATCH", `/v1/spaces/${spaceId}`, { logo: "Lightbulb" });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ logo: "Lightbulb" });
      expect(SPACE_ICONS.some((icon) => icon.name === "Lightbulb")).toBe(true);
    } finally {
      await runtime.close();
    }
  });

  it("refuses a second community space with the same name", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const call = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });

      // The community already has its default "General" space.
      for (const name of ["General", " general ", "GENERAL"]) {
        const duplicate = await call("POST", "/v1/spaces", { name });
        expect(duplicate.status).toBe(409);
        expect(duplicate.body).toMatchObject({ details: { reason: "space_name_taken" } });
      }

      const questions = await call("POST", "/v1/spaces", { name: "Questions" });
      expect(questions.status).toBe(201);
      const questionsId = (questions.body as { id: string }).id;

      // Renaming onto another space's name is refused; keeping its own name isn't.
      const renamed = await call("PATCH", `/v1/spaces/${questionsId}`, { name: "general" });
      expect(renamed.status).toBe(409);
      expect(renamed.body).toMatchObject({ details: { reason: "space_name_taken" } });
      const unchanged = await call("PATCH", `/v1/spaces/${questionsId}`, {
        name: "questions",
      });
      expect(unchanged.status).toBe(200);
      expect(unchanged.body).toMatchObject({ name: "questions" });

      const listed = await call("GET", "/v1/spaces");
      const names = (listed.body as { items: Array<{ name: string }> }).items.map(
        (space) => space.name,
      );
      expect(names.filter((name) => name.toLowerCase() === "general")).toHaveLength(1);

      // A double submit creates one space, not "Ideas" and "ideas-2" (#1040).
      const submits = await Promise.all(
        [0, 1, 2].map(() => call("POST", "/v1/spaces", { name: "Ideas" })),
      );
      expect(submits.map((response) => response.status).sort()).toEqual([201, 409, 409]);
      const afterDoubleSubmit = await call("GET", "/v1/spaces");
      expect(
        (afterDoubleSubmit.body as { items: Array<{ name: string }> }).items.filter(
          (space) => space.name === "Ideas",
        ),
      ).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("lets the team post into a space, admin-only ones too, with the right permission (#994)", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    try {
      const world = await seedWorld(runtime, clock);
      const ownerHeaders = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const memberHeaders = {
        cookie: world.member.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const [memberAccount] = await runtime.db
        .select({ id: schema.schoolAccounts.id })
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, world.schoolA.id),
            eq(schema.schoolAccounts.userId, world.member.id),
          ),
        );
      const setMemberPermissions = (permissions: string[]) =>
        runtime.db
          .update(schema.memberships)
          .set({ permissions })
          .where(eq(schema.memberships.schoolAccountId, memberAccount!.id));
      const post = (headers: Record<string, string>, spaceId: string, title: string) =>
        dispatch(runtime, {
          method: "POST",
          path: `/v1/spaces/${spaceId}/posts`,
          headers,
          body: { title, content: "Read this first." },
        });

      await runtime.db
        .update(schema.communities)
        .set({ enabled: true })
        .where(eq(schema.communities.schoolId, world.schoolA.id));
      const announcements = await dispatch(runtime, {
        method: "POST",
        path: "/v1/spaces",
        headers: ownerHeaders,
        body: {
          name: "Announcements",
          whoCanPost: "admin",
          unlocks: [{ entityType: "community", planIds: [] }],
        },
      });
      expect(announcements.status).toBe(201);
      const announcementsId = (announcements.body as { id: string }).id;

      // A community member can read the space and follows it, but can't post.
      const signedUp = await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/auth/sign-up",
        headers: { "x-school-id": world.schoolA.publicId },
        body: {
          schoolId: world.schoolA.publicId,
          email: "announcement-reader@example.com",
          password: "learner-password-1",
          name: "Reader",
        },
      });
      expect(signedUp.status).toBe(201);
      const learnerHeaders = {
        cookie: learnerCookie(signedUp),
        "x-school-id": world.schoolA.publicId,
      };
      const [learner] = await runtime.db
        .select({ id: schema.schoolAccounts.id })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "announcement-reader@example.com"));
      const [community] = await runtime.db
        .select({ publicId: schema.communities.publicId })
        .from(schema.communities)
        .where(eq(schema.communities.schoolId, world.schoolA.id));
      await runtime.db.insert(schema.learnerMemberships).values({
        id: "77777777-7777-4777-8777-777777777771",
        publicId: "lrm_announcement_reader",
        schoolId: world.schoolA.id,
        schoolAccountId: learner!.id,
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
      const followed = await dispatch(runtime, {
        method: "PUT",
        path: `/v1/learner/spaces/${announcementsId}/follow`,
        headers: learnerHeaders,
      });
      expect(followed.status).toBe(200);
      const learnerPost = await dispatch(runtime, {
        method: "POST",
        path: `/v1/learner/spaces/${announcementsId}/posts`,
        headers: learnerHeaders,
        body: { title: "Me too", content: "Hello" },
      });
      expect(learnerPost.status).toBe(403);

      // The owner announces in the admin-only space.
      const announced = await post(ownerHeaders, announcementsId, "Welcome");
      expect(announced.status).toBe(201);
      expect(announced.body).toMatchObject({
        title: "Welcome",
        content: "Read this first.",
        spaceId: announcementsId,
        authorKind: "admin",
        pinned: false,
      });
      const announcedId = (announced.body as { id: string }).id;
      const feed = await dispatch(runtime, {
        method: "GET",
        path: `/v1/learner/feed?spaceId=${announcementsId}`,
        headers: learnerHeaders,
      });
      expect(feed.status).toBe(200);
      expect((feed.body as { items: Array<{ id: string }> }).items.map((item) => item.id)).toEqual([
        announcedId,
      ]);
      // Followers hear about it from the worker's queue.
      await runQueuedNotificationFanouts(runtime.db, runtime.clock);
      const notified = await runtime.db
        .select({ type: schema.notifications.type, href: schema.notifications.href })
        .from(schema.notifications)
        .where(eq(schema.notifications.schoolAccountId, learner!.id));
      expect(notified).toEqual([
        {
          type: "community_post_created",
          href: `/dashboard/s/${announcementsId}/${announcedId}`,
        },
      ]);

      // Writing communities isn't enough; moderating them is.
      await setMemberPermissions(["communities:read", "communities:write"]);
      const refused = await post(memberHeaders, announcementsId, "Not allowed");
      expect(refused.status).toBe(403);
      await setMemberPermissions(["communities:read", "communities:moderate"]);
      const moderatorPost = await post(memberHeaders, announcementsId, "From a moderator");
      expect(moderatorPost.status).toBe(201);

      // A course's discussion space follows products:write instead.
      const course = await dispatch(runtime, {
        method: "POST",
        path: "/v1/products",
        headers: ownerHeaders,
        body: { kind: "course", title: "Pottery" },
      });
      expect(course.status).toBe(201);
      const courseId = (course.body as { id: string }).id;
      const discussions = await dispatch(runtime, {
        method: "PATCH",
        path: `/v1/products/${courseId}`,
        headers: ownerHeaders,
        body: { discussions: true },
      });
      expect(discussions.status).toBe(200);
      const courseRead = await dispatch(runtime, {
        method: "GET",
        path: `/v1/products/${courseId}`,
        headers: ownerHeaders,
      });
      const courseSpaceId = (courseRead.body as { discussionSpaceId: string })
        .discussionSpaceId;
      expect(courseSpaceId).toBeTruthy();
      const notCourseManager = await post(memberHeaders, courseSpaceId, "Course news");
      expect(notCourseManager.status).toBe(403);
      await setMemberPermissions(["products:write"]);
      const courseManagerPost = await post(memberHeaders, courseSpaceId, "Course news");
      expect(courseManagerPost.status).toBe(201);
      expect(courseManagerPost.body).toMatchObject({ spaceId: courseSpaceId });
      const notModerator = await post(memberHeaders, announcementsId, "Not allowed");
      expect(notModerator.status).toBe(403);

      const missing = await post(ownerHeaders, "spc_missing", "Nowhere");
      expect(missing.status).toBe(404);
      const untitled = await dispatch(runtime, {
        method: "POST",
        path: `/v1/spaces/${announcementsId}/posts`,
        headers: ownerHeaders,
        body: { content: "No title" },
      });
      expect(untitled.status).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  it("models discussions with spaces only, without legacy categories (#1053)", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-04T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const call = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });

      const community = await call("GET", "/v1/community");
      expect(community.status).toBe(200);
      expect(community.body).not.toHaveProperty("categories");
      const communityId = (community.body as { id: string }).id;
      // The category and community-post operations are gone, so no route answers.
      const removed = [
        ["POST", `/v1/communities/${communityId}/categories`, { category: "Q&A" }],
        ["DELETE", `/v1/communities/${communityId}/categories/General`, {}],
        [
          "POST",
          `/v1/communities/${communityId}/posts`,
          { title: "Hello", content: "World", category: "General" },
        ],
      ] as const;
      for (const [method, path, body] of removed) {
        const response = await call(method, path, body);
        expect(response.status).toBeGreaterThanOrEqual(400);
      }

      const spaces = (await call("GET", "/v1/spaces")).body as {
        items: Array<{ id: string; name: string }>;
      };
      const generalId = spaces.items.find((space) => space.name === "General")!.id;
      const ideas = await call("POST", "/v1/spaces", { name: "Ideas" });
      expect(ideas.status).toBe(201);
      const ideasId = (ideas.body as { id: string }).id;
      const inGeneral = await call("POST", `/v1/spaces/${generalId}/posts`, {
        title: "In General",
        content: "Hello",
      });
      expect(inGeneral.status).toBe(201);
      expect(inGeneral.body).not.toHaveProperty("category");
      const inIdeas = await call("POST", `/v1/spaces/${ideasId}/posts`, {
        title: "In Ideas",
        content: "Hello",
      });
      expect(inIdeas.status).toBe(201);

      const listed = await call("GET", `/v1/communities/${communityId}/posts?spaceId=${ideasId}`);
      expect(listed.status).toBe(200);
      expect(
        (listed.body as { items: Array<{ title: string; spaceId: string }> }).items.map(
          (post) => [post.title, post.spaceId],
        ),
      ).toEqual([["In Ideas", ideasId]]);
      const all = await call("GET", `/v1/communities/${communityId}/posts`);
      expect((all.body as { items: unknown[] }).items).toHaveLength(2);
      const unknownSpace = await call(
        "GET",
        `/v1/communities/${communityId}/posts?spaceId=spc_missing`,
      );
      expect(unknownSpace.status).toBe(404);
    } finally {
      await runtime.close();
    }
  });
});
