import { describe, expect, it } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "@codelitdev/platform";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { seedWorld } from "../seed.js";
import { importLegacyDomains } from "./domains.js";
import { importLegacyCommunities } from "./communities.js";
import { importLegacyLearners } from "./learners.js";
import { importLegacyProducts } from "./products.js";
import { accessibleSpaceIds } from "../space-access.js";

describe.serial("legacy community migration", () => {
  it("imports community-owned data, flattens replies, and is idempotent", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const domain = await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [
        {
          _id: "legacy-domain-community",
          name: "community-school",
          email: world.owner.email,
        },
      ],
    });
    expect(domain.counts.imported).toBe(1);
    const school = (
      await runtime.db
        .select({ id: schema.schools.id })
        .from(schema.schools)
        .where(eq(schema.schools.subdomain, "community-school"))
    )[0]!;
    const learnerSourceId = "legacy-learner-community-1";
    await importLegacyLearners(runtime.db, {
      clock,
      mode: "apply",
      records: [
        {
          _id: learnerSourceId,
          domain: "legacy-domain-community",
          email: "learner@example.com",
          name: "Community Learner",
        },
      ],
    });
    const learner = (
      await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.publicId, learnerSourceId))
    )[0]!;
    const learnerId = learner.id;
    const mediaId = uuidv7(clock);
    await runtime.db.insert(schema.media).values({
      id: mediaId,
      publicId: "media-community-1",
      schoolId: school.id,
      mediaLitId: "medialit-community-1",
      canonicalUrl: "https://media.example/community-1.png",
      thumbnailUrl: null,
      fileName: "community-1.png",
      mimeType: "image/png",
      byteSize: 128,
      width: 640,
      height: 360,
      kind: "image",
      altText: "Community attachment",
      caption: "",
      accessPolicy: "public",
      status: "active",
      createdBy: world.owner.id,
      createdBySchoolAccountId: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await runtime.db.insert(schema.migrationMappings).values({
      id: uuidv7(clock),
      sourceSystem: "courselit-mongo",
      sourceCollection: "media",
      sourceId: "legacy-media-community-1",
      targetTable: "media",
      targetId: mediaId,
      schoolId: school.id,
      runId: domain.runId,
      createdAt: clock.now(),
    });

    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [
          {
            communityId: "legacy-community-1",
            domain: "legacy-domain-community",
            name: "Creators",
            slug: "creators",
            description: { type: "doc", content: [] },
            banner: "Welcome",
            categories: ["General", "Questions"],
            enabled: true,
            autoAcceptMembers: false,
            creatorId: world.owner.id,
          },
          // A deleted one keeps its own address, clear of the live one's.
          {
            communityId: "legacy-community-gone",
            domain: "legacy-domain-community",
            name: "Community",
            slug: "community",
            deleted: true,
            creatorId: world.owner.id,
          },
        ],
        plans: [
          {
            planId: "legacy-community-plan",
            communityId: "legacy-community-1",
            name: "Free access",
            type: "free",
            isDefault: true,
          },
        ],
        memberships: [
          {
            membershipId: "legacy-community-membership",
            communityId: "legacy-community-1",
            userId: learnerSourceId,
            userKind: "learner",
            paymentPlanId: "legacy-community-plan",
            status: "active",
            role: "member",
            joiningReason: "I want to learn with other creators.",
          },
        ],
        posts: [
          {
            postId: "legacy-community-post-1",
            communityId: "legacy-community-1",
            userId: world.owner.id,
            userKind: "admin",
            title: "Welcome",
            content: { type: "doc", content: [] },
            category: "General",
            pinned: true,
            media: [{ mediaId: "legacy-media-community-1" }],
          },
          {
            postId: "legacy-community-post-2",
            communityId: "legacy-community-1",
            userId: learnerSourceId,
            userKind: "learner",
            title: "Question",
            content: "How do I get started?",
            category: "Questions",
            media: [
              {
                type: "gif",
                title: "GIF",
                url: "https://media1.giphy.com/media/legacy/200.gif",
              },
              {
                type: "youtube",
                title: "YouTube Video",
                url: "https://www.youtube.com/embed/dQw4w9WgXcQ",
              },
            ],
          },
        ],
        comments: [
          {
            commentId: "legacy-community-comment-1",
            postId: "legacy-community-post-2",
            userId: world.owner.id,
            userKind: "admin",
            content: "Start with the welcome post.",
            replies: [
              {
                replyId: "legacy-community-reply-1",
                userId: learnerSourceId,
                userKind: "learner",
                content: "Thank you!",
              },
            ],
          },
        ],
        reactions: [
          {
            reactionId: "legacy-community-reaction-1",
            entityType: "post",
            entityId: "legacy-community-post-2",
            userId: learnerSourceId,
            userKind: "learner",
            emoji: "👍",
          },
        ],
        subscribers: [
          {
            subscriptionId: "legacy-community-subscription-1",
            postId: "legacy-community-post-2",
            userId: learnerSourceId,
            userKind: "learner",
          },
        ],
        reports: [
          {
            reportId: "legacy-community-report-1",
            communityId: "legacy-community-1",
            contentType: "post",
            contentId: "legacy-community-post-2",
            userId: learnerSourceId,
            userKind: "learner",
            reason: "Needs review",
          },
        ],
      },
    });

    expect(result.counts).toMatchObject({
      seen: 10,
      ready: 11,
      imported: 11,
      rejected: 0,
      communitiesImported: 2,
      plansImported: 1,
      membershipsImported: 1,
      postsImported: 2,
      commentsImported: 2,
      reactionsImported: 1,
      subscribersImported: 1,
      reportsImported: 1,
    });
    const community = (
      await runtime.db
        .select()
        .from(schema.communities)
        .where(eq(schema.communities.publicId, "legacy-community-1"))
    )[0]!;
    // 1.0's one community per school is at /join, which looks it up as "community".
    expect(community).toMatchObject({ schoolId: school.id, slug: "community" });
    const [gone] = await runtime.db
      .select({ slug: schema.communities.slug, deletedAt: schema.communities.deletedAt })
      .from(schema.communities)
      .where(eq(schema.communities.publicId, "legacy-community-gone"));
    expect(gone?.slug).toBe("community-deleted-legacy-community-gone");
    expect(gone?.deletedAt).not.toBeNull();
    // Main's discussion categories become spaces open to the community's members,
    // and each post lands in its category's space.
    const spaces = await runtime.db
      .select({ id: schema.spaces.id, name: schema.spaces.name })
      .from(schema.spaces)
      .innerJoin(schema.spaceUnlocks, eq(schema.spaceUnlocks.spaceId, schema.spaces.id))
      .where(
        and(
          eq(schema.spaces.schoolId, school.id),
          eq(schema.spaceUnlocks.entityType, "community"),
          eq(schema.spaceUnlocks.entityId, "legacy-community-1"),
        ),
      );
    expect(spaces.map((space) => space.name).sort()).toEqual(["General", "Questions"]);
    const spaceIdByName = new Map(spaces.map((space) => [space.name, space.id]));
    const [questionPost] = await runtime.db
      .select()
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.publicId, "legacy-community-post-2"));
    expect(questionPost?.spaceId).toBe(spaceIdByName.get("Questions")!);
    const [welcomePost] = await runtime.db
      .select({ spaceId: schema.communityPosts.spaceId })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.publicId, "legacy-community-post-1"));
    expect(welcomePost?.spaceId).toBe(spaceIdByName.get("General")!);
    expect(questionPost?.gifUrls).toEqual([
      "https://media1.giphy.com/media/legacy/200.gif",
    ]);
    expect(questionPost?.videoUrls).toEqual([
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    ]);
    const comments = await runtime.db
      .select()
      .from(schema.communityComments)
      .where(eq(schema.communityComments.communityId, community.id));
    expect(comments).toHaveLength(2);
    expect(comments.find((comment) => comment.publicId === "legacy-community-reply-1")?.parentCommentId).toBe(
      comments.find((comment) => comment.publicId === "legacy-community-comment-1")?.id,
    );
    expect(
      await runtime.db
        .select()
        .from(schema.learnerMemberships)
        .where(
          and(
            eq(schema.learnerMemberships.schoolAccountId, learnerId),
            eq(schema.learnerMemberships.entityType, "community"),
          ),
        ),
    ).toHaveLength(1);
    // An imported active member follows the community's auto-follow spaces
    // (categories become spaces with auto-follow on), like a member who joins.
    const follows = await runtime.db
      .select({ spaceId: schema.spaceFollowers.spaceId })
      .from(schema.spaceFollowers)
      .where(eq(schema.spaceFollowers.schoolAccountId, learnerId));
    expect(follows.map((row) => row.spaceId).sort()).toEqual(
      [spaceIdByName.get("General")!, spaceIdByName.get("Questions")!].sort(),
    );
    expect(
      await runtime.db
        .select()
        .from(schema.mediaReferences)
        .where(
          and(
            eq(schema.mediaReferences.mediaId, mediaId),
            eq(schema.mediaReferences.resourcePublicId, "legacy-community-post-1"),
          ),
        ),
    ).toHaveLength(1);

    const second = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [{ communityId: "legacy-community-1", domain: "legacy-domain-community", name: "Creators", slug: "creators", creatorId: world.owner.id }],
        plans: [{ planId: "legacy-community-plan", communityId: "legacy-community-1", name: "Free access", type: "free" }],
        memberships: [{ membershipId: "legacy-community-membership", communityId: "legacy-community-1", userId: learnerSourceId, userKind: "learner" }],
        posts: [{ postId: "legacy-community-post-1", communityId: "legacy-community-1", userId: world.owner.id, userKind: "admin" }],
        comments: [{ commentId: "legacy-community-comment-1", postId: "legacy-community-post-2", userId: world.owner.id, userKind: "admin" }],
        reactions: [{ reactionId: "legacy-community-reaction-1", entityType: "post", entityId: "legacy-community-post-2", userId: learnerSourceId, userKind: "learner", emoji: "👍" }],
        subscribers: [{ subscriptionId: "legacy-community-subscription-1", postId: "legacy-community-post-2", userId: learnerSourceId, userKind: "learner" }],
        reports: [{ reportId: "legacy-community-report-1", communityId: "legacy-community-1", contentType: "post", contentId: "legacy-community-post-2", userId: learnerSourceId, userKind: "learner" }],
      },
    });
    expect(second.counts.alreadyMapped).toBe(8);
    expect(second.counts.imported).toBe(0);
    await runtime.close();
  });

  it("rejects media until a MediaLit catalog mapping exists", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: "legacy-domain-media-community", name: "media-community", email: world.owner.email }],
    });
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      exportData: {
        communities: [{ communityId: "legacy-community-media", domain: "legacy-domain-media-community", name: "Media", creatorId: world.owner.id }],
        plans: [],
        memberships: [],
        posts: [{ postId: "legacy-post-media", communityId: "legacy-community-media", userId: world.owner.id, userKind: "admin", media: [{ mediaId: "legacy-media-1" }] }],
        comments: [],
        reactions: [],
        subscribers: [],
        reports: [],
      },
      mode: "apply",
    });
    expect(result.rejectionByCode.media_requires_medialit).toBe(1);
    expect(result.counts.imported).toBe(1);
    expect(
      await runtime.db
        .select()
        .from(schema.communityPosts)
        .where(eq(schema.communityPosts.publicId, "legacy-post-media")),
    ).toHaveLength(0);
    await runtime.close();
  });
  it("imports a v0 community: owner as creator, v0 plans and roles", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: "legacy-domain-v0-community", name: "v0-community", email: world.owner.email }],
    });
    await importLegacyLearners(runtime.db, {
      clock,
      mode: "apply",
      records: [
        { _id: "v0-moderator", domain: "legacy-domain-v0-community", email: "moderator@example.com" },
        { _id: "v0-commenter", domain: "legacy-domain-v0-community", email: "commenter@example.com" },
      ],
    });
    // v0's own shapes: no creator on the community, which names its default
    // plan; amounts in the field each plan type uses.
    const v0Plan = (planId: string, fields: Record<string, unknown>) => ({
      planId,
      domain: "legacy-domain-v0-community",
      entityId: "v0-community",
      entityType: "community",
      userId: "v0-owner",
      name: planId,
      archived: false,
      internal: false,
      oneTimeAmount: 0,
      emiAmount: 0,
      emiTotalInstallments: 0,
      subscriptionMonthlyAmount: 0,
      subscriptionYearlyAmount: 0,
      ...fields,
    });
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [
          {
            communityId: "v0-community",
            domain: "legacy-domain-v0-community",
            name: "Makers",
            slug: "makers",
            defaultPaymentPlan: "v0-monthly",
          },
        ],
        plans: [
          v0Plan("v0-monthly", { type: "subscription", subscriptionMonthlyAmount: 9.5 }),
          v0Plan("v0-lifetime", { type: "onetime", oneTimeAmount: 99 }),
          v0Plan("v0-old", { type: "subscription", subscriptionYearlyAmount: 50, archived: true }),
          // The internal free plan v0 put staff on; it names no community.
          { planId: "v0-internal", domain: "legacy-domain-v0-community", userId: "v0-owner", name: "Internal", type: "free", internal: true, archived: false },
        ],
        memberships: [
          { membershipId: "v0-m1", entityId: "v0-community", entityType: "community", userId: "v0-moderator", paymentPlanId: "v0-internal", role: "moderate", status: "active" },
          { membershipId: "v0-m2", entityId: "v0-community", entityType: "community", userId: "v0-commenter", paymentPlanId: "v0-lifetime", role: "comment", status: "pending" },
        ],
        posts: [],
        comments: [],
        reactions: [],
        subscribers: [],
        reports: [],
      },
    });
    expect(result.rejectionByCode).toEqual({});
    expect(result.counts).toMatchObject({
      communitiesImported: 1,
      plansImported: 3,
      internalPlansSkipped: 1,
      membershipsImported: 2,
    });
    const [community] = await runtime.db
      .select({ createdBy: schema.communities.createdBy })
      .from(schema.communities)
      .where(eq(schema.communities.publicId, "v0-community"));
    expect(community?.createdBy).toBe(world.owner.id);
    const plans = await runtime.db
      .select({
        publicId: schema.storefrontPlans.publicId,
        kind: schema.storefrontPlans.kind,
        amountMinor: schema.storefrontPlans.amountMinor,
        billingInterval: schema.storefrontPlans.billingInterval,
        subscriptionMonthlyAmount: schema.storefrontPlans.subscriptionMonthlyAmount,
        subscriptionYearlyAmount: schema.storefrontPlans.subscriptionYearlyAmount,
        oneTimeAmount: schema.storefrontPlans.oneTimeAmount,
        status: schema.storefrontPlans.status,
        isDefault: schema.storefrontPlans.isDefault,
      })
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.entityId, "v0-community"));
    expect(plans.sort((a, b) => a.publicId.localeCompare(b.publicId))).toEqual([
      // Only the amount a plan uses is kept; v0's zeros in the rest aren't.
      { publicId: "v0-lifetime", kind: "one_time", amountMinor: 9900, billingInterval: null, subscriptionMonthlyAmount: null, subscriptionYearlyAmount: null, oneTimeAmount: 99, status: "active", isDefault: false },
      { publicId: "v0-monthly", kind: "subscription", amountMinor: 950, billingInterval: "month", subscriptionMonthlyAmount: 9.5, subscriptionYearlyAmount: null, oneTimeAmount: null, status: "active", isDefault: true },
      { publicId: "v0-old", kind: "subscription", amountMinor: 5000, billingInterval: "year", subscriptionMonthlyAmount: null, subscriptionYearlyAmount: 50, oneTimeAmount: null, status: "archived", isDefault: false },
    ]);
    const roles = await runtime.db
      .select({
        publicId: schema.learnerMemberships.publicId,
        role: schema.learnerMemberships.role,
        paymentPlanId: schema.learnerMemberships.paymentPlanId,
      })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityId, "v0-community"));
    // v0's roles are kept as they were, whatever the status.
    expect(roles.filter(({ publicId }) => publicId.startsWith("v0-m")).sort((a, b) => a.publicId.localeCompare(b.publicId))).toEqual([
      { publicId: "v0-m1", role: "moderate", paymentPlanId: null },
      { publicId: "v0-m2", role: "comment", paymentPlanId: "v0-lifetime" },
    ]);
    await runtime.close();
  });
  it("merges a school's several v0 communities into one, as spaces", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: "legacy-domain-merge", name: "merge-school", email: world.owner.email }],
    });
    await importLegacyLearners(runtime.db, {
      clock,
      mode: "apply",
      records: [
        { _id: "both-groups", domain: "legacy-domain-merge", email: "both@example.com" },
        { _id: "second-only", domain: "legacy-domain-merge", email: "second@example.com" },
      ],
    });
    await importLegacyProducts(runtime.db, {
      clock,
      mode: "apply",
      courses: [
        {
          _id: "65a000000000000000000099",
          courseId: "included-course",
          domain: "legacy-domain-merge",
          title: "Included course",
          slug: "included-course",
          type: "course",
          creatorId: world.owner.id,
          published: true,
          privacy: "public",
          groups: [],
          lessons: [],
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z",
        },
      ],
      lessons: [],
    });
    const community = (communityId: string, name: string, createdAt: string) => ({
      communityId,
      domain: "legacy-domain-merge",
      name,
      slug: communityId,
      categories: ["General", "Wins"],
      defaultPaymentPlan: `${communityId}-free`,
      enabled: true,
      createdAt,
      updatedAt: createdAt,
    });
    const freePlan = (communityId: string) => ({ planId: `${communityId}-free`, entityId: communityId, entityType: "community", name: "Free", type: "free", archived: false, internal: false });
    const membership = (membershipId: string, communityId: string, userId: string, fields: Record<string, unknown>) => ({ membershipId, entityId: communityId, entityType: "community", userId, paymentPlanId: `${communityId}-free`, ...fields });
    const post = (postId: string, communityId: string) => ({ postId, communityId, userId: "both-groups", title: postId, content: "Hello", category: "Wins" });
    // How v0 keeps a post's file.
    const picture = {
      type: "image",
      title: "photo.png",
      media: { mediaId: "v0-photo", file: "https://media.example/v0-photo.png", mimeType: "image/png", originalFileName: "photo.png", size: 10, access: "public" },
    };
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        // The newer one comes first, so order doesn't decide the base.
        communities: [
          community("cohort-two", "Cohort two", "2025-06-01T00:00:00.000Z"),
          community("cohort-one", "Cohort one", "2025-01-01T00:00:00.000Z"),
          // Older, but learners couldn't use it, so it isn't the base.
          { ...community("cohort-zero", "Cohort zero", "2024-01-01T00:00:00.000Z"), enabled: false },
        ],
        plans: [freePlan("cohort-one"), { ...freePlan("cohort-two"), includedProducts: ["included-course"] }, freePlan("cohort-zero")],
        memberships: [
          membership("m-1", "cohort-one", "both-groups", { status: "pending", role: "comment" }),
          membership("m-2", "cohort-two", "both-groups", { status: "active", role: "moderate" }),
          membership("m-3", "cohort-two", "second-only", { status: "active", role: "post" }),
        ],
        posts: [post("p-1", "cohort-one"), { ...post("p-2", "cohort-two"), media: [picture] }],
        comments: [],
        reactions: [],
        subscribers: [],
        reports: [],
      },
    });
    expect(result.rejectionByCode).toEqual({});
    expect(result.counts).toMatchObject({
      communitiesImported: 1,
      communitiesMerged: 2,
      plansImported: 3,
      membershipsImported: 2,
      membershipsMerged: 1,
      postsImported: 2,
    });
    expect(result.warnings.map(({ code, sourceId }) => `${code}:${sourceId}`).sort()).toEqual([
      "communities_merged:cohort-two",
      "communities_merged:cohort-zero",
      "moderator_role_reduced:m-2",
      "space_closed:cohort-zero",
    ]);

    const communities = await runtime.db
      .select({ publicId: schema.communities.publicId, name: schema.communities.name, enabled: schema.communities.enabled })
      .from(schema.communities)
      .innerJoin(schema.schools, eq(schema.schools.id, schema.communities.schoolId))
      .where(eq(schema.schools.subdomain, "merge-school"));
    expect(communities).toEqual([{ publicId: "cohort-one", name: "Cohort one", enabled: true }]);
    // Each v0 community is one space, its posts in it; categories don't split them.
    const posts = await runtime.db
      .select({ publicId: schema.communityPosts.publicId, space: schema.spaces.name })
      .from(schema.communityPosts)
      .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
      .where(inArray(schema.communityPosts.publicId, ["p-1", "p-2"]));
    expect(posts.sort((a, b) => a.publicId.localeCompare(b.publicId))).toEqual([
      { publicId: "p-1", space: "Cohort one" },
      { publicId: "p-2", space: "Cohort two" },
    ]);
    // Someone in both is one member: active, posting. Moderating one of the
    // joined communities doesn't carry over to the others.
    const members = await runtime.db
      .select({ email: schema.schoolAccounts.email, status: schema.learnerMemberships.status, role: schema.learnerMemberships.role, plan: schema.learnerMemberships.paymentPlanId })
      .from(schema.learnerMemberships)
      .innerJoin(schema.schoolAccounts, eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId))
      .where(and(eq(schema.learnerMemberships.entityType, "community"), eq(schema.learnerMemberships.entityId, "cohort-one")));
    expect(members.filter(({ email }) => email !== world.owner.email).sort((a, b) => a.email.localeCompare(b.email))).toEqual([
      { email: "both@example.com", status: "active", role: "post", plan: "cohort-two-free" },
      { email: "second@example.com", status: "active", role: "post", plan: "cohort-two-free" },
    ]);
    // Both plans belong to the one community; only the base's is offered.
    const plans = await runtime.db
      .select({ publicId: schema.storefrontPlans.publicId, entityId: schema.storefrontPlans.entityId, status: schema.storefrontPlans.status, isDefault: schema.storefrontPlans.isDefault, includedProducts: schema.storefrontPlans.includedProducts })
      .from(schema.storefrontPlans)
      .where(inArray(schema.storefrontPlans.publicId, ["cohort-one-free", "cohort-two-free"]));
    expect(plans.sort((a, b) => a.publicId.localeCompare(b.publicId))).toEqual([
      { publicId: "cohort-one-free", entityId: "cohort-one", status: "active", isDefault: true, includedProducts: [] },
      { publicId: "cohort-two-free", entityId: "cohort-one", status: "archived", isDefault: false, includedProducts: ["included-course"] },
    ]);
    // The post's file joins the school's catalog, in v0's MediaLit group.
    const files = await runtime.db
      .select({ mediaLitId: schema.media.mediaLitId, group: schema.media.mediaLitGroup })
      .from(schema.media)
      .innerJoin(schema.mediaReferences, eq(schema.mediaReferences.mediaId, schema.media.id))
      .where(and(eq(schema.mediaReferences.resourceType, "community_content"), eq(schema.mediaReferences.resourcePublicId, "p-2")));
    expect(files).toEqual([{ mediaLitId: "v0-photo", group: "merge-school" }]);
    await runtime.close();
  });

  it("merges communities that charge, keeping a paid one's space behind its plans", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: "legacy-domain-paid", name: "paid-school", email: world.owner.email }],
    });
    await importLegacyLearners(runtime.db, {
      clock,
      mode: "apply",
      records: ["buyer", "free-joiner", "both-paid", "unplanned"].map((id) => ({ _id: id, domain: "legacy-domain-paid", email: `${id}@example.com` })),
    });
    const community = (communityId: string, name: string, createdAt: string) => ({
      communityId,
      domain: "legacy-domain-paid",
      name,
      slug: communityId,
      defaultPaymentPlan: `${communityId}-plan`,
      enabled: true,
      createdAt,
      updatedAt: createdAt,
    });
    const plan = (communityId: string, type: "free" | "onetime") => ({ planId: `${communityId}-plan`, entityId: communityId, entityType: "community", name: type, type, oneTimeAmount: type === "onetime" ? 10 : undefined, archived: false, internal: false });
    const membership = (membershipId: string, communityId: string, userId: string, paymentPlanId: string | null = `${communityId}-plan`) => ({ membershipId, entityId: communityId, entityType: "community", userId, paymentPlanId, status: "active", role: "post" });
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [
          community("free-one", "Free", "2025-01-01T00:00:00.000Z"),
          community("paid-one", "Paid", "2025-02-01T00:00:00.000Z"),
          community("paid-two", "Paid two", "2025-03-01T00:00:00.000Z"),
        ],
        plans: [plan("free-one", "free"), plan("paid-one", "onetime"), plan("paid-two", "onetime")],
        memberships: [
          // Free first, then paid: the paid plan is the one kept.
          membership("m-both-free", "free-one", "buyer"),
          membership("m-buyer", "paid-one", "buyer"),
          membership("m-free", "free-one", "free-joiner"),
          membership("m-both-1", "paid-one", "both-paid"),
          membership("m-both-2", "paid-two", "both-paid"),
          membership("m-unplanned", "paid-two", "unplanned", null),
        ],
        posts: [],
        comments: [],
        reactions: [],
        subscribers: [],
        reports: [],
      },
    });
    expect(result.rejectionByCode).toEqual({});
    expect(result.counts).toMatchObject({ communitiesImported: 1, communitiesMerged: 2, spacesLocked: 2, plansImported: 3 });
    expect(result.warnings.filter(({ code }) => code === "space_access_lost").map(({ sourceId }) => sourceId).sort()).toEqual(["m-both-2", "m-unplanned"]);

    const [school] = await runtime.db.select({ id: schema.schools.id }).from(schema.schools).where(eq(schema.schools.subdomain, "paid-school"));
    // Every community's plans are still on sale; the base's is the default.
    const plans = await runtime.db
      .select({ id: schema.storefrontPlans.publicId, status: schema.storefrontPlans.status, isDefault: schema.storefrontPlans.isDefault, entityId: schema.storefrontPlans.entityId })
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.schoolId, school!.id));
    expect(plans.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "free-one-plan", status: "active", isDefault: true, entityId: "free-one" },
      { id: "paid-one-plan", status: "active", isDefault: false, entityId: "free-one" },
      { id: "paid-two-plan", status: "active", isDefault: false, entityId: "free-one" },
    ]);
    const spaces = await runtime.db.select({ id: schema.spaces.id, name: schema.spaces.name }).from(schema.spaces).where(eq(schema.spaces.schoolId, school!.id));
    const spaceNames = new Map(spaces.map(({ id, name }) => [id, name]));
    const reach = async (userId: string) => {
      const [account] = await runtime.db.select({ id: schema.schoolAccounts.id }).from(schema.schoolAccounts).where(eq(schema.schoolAccounts.publicId, userId));
      const ids = await accessibleSpaceIds(runtime.db, school!.id, account!.id, "email");
      return [...ids].map((id) => spaceNames.get(id)).sort();
    };
    expect(await reach("buyer")).toEqual(["Free", "Paid"]);
    expect(await reach("free-joiner")).toEqual(["Free"]);
    expect(await reach("both-paid")).toEqual(["Free", "Paid"]);
    expect(await reach("unplanned")).toEqual(["Free"]);
    await runtime.close();
  });
  it("keeps each community that approved its members to those it let in", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const domain = "legacy-domain-approval";
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: domain, name: "approval-school", email: world.owner.email }],
    });
    await importLegacyLearners(runtime.db, {
      clock,
      mode: "apply",
      records: ["in-both", "only-second", "base-moderator", "was-moderator", "off-member"].map((id) => ({ _id: id, domain, email: `${id}@example.com` })),
    });
    const community = (communityId: string, name: string, createdAt: string, fields: Record<string, unknown> = {}) => ({
      communityId,
      domain,
      name,
      slug: communityId,
      defaultPaymentPlan: `${communityId}-plan`,
      autoAcceptMembers: false,
      enabled: true,
      createdAt,
      updatedAt: createdAt,
      ...fields,
    });
    const plan = (communityId: string) => ({ planId: `${communityId}-plan`, entityId: communityId, entityType: "community", name: communityId, type: "free", archived: false, internal: false });
    const membership = (communityId: string, userId: string, status = "active", role = "post") => ({ membershipId: `${communityId}:${userId}`, entityId: communityId, entityType: "community", userId, paymentPlanId: `${communityId}-plan`, status, role });
    const post = (postId: string, communityId: string) => ({ postId, communityId, userId: "in-both", title: postId, content: "Hello", category: "Wins" });
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [
          community("base", "Members", "2025-01-01T00:00:00.000Z"),
          // The same name, but a community of its own.
          community("second", " members ", "2025-02-01T00:00:00.000Z"),
          community("off", "Archive", "2025-03-01T00:00:00.000Z", { enabled: false, autoAcceptMembers: true }),
          // Nothing let anyone into it but the team.
          community("planless", "Planless", "2025-04-01T00:00:00.000Z"),
          community("gone", "Gone", "2024-01-01T00:00:00.000Z", { deleted: true }),
        ],
        plans: [plan("base"), plan("second"), plan("off")],
        memberships: [
          membership("base", "in-both"),
          membership("second", "in-both"),
          membership("second", "only-second"),
          membership("base", "base-moderator", "active", "moderate"),
          membership("second", "base-moderator", "active", "moderate"),
          // No longer a moderator there, but still in the other one.
          membership("base", "was-moderator", "expired", "moderate"),
          membership("second", "was-moderator", "active", "comment"),
          membership("off", "off-member"),
        ],
        posts: [post("in-base", "base"), post("in-second", "second"), post("in-off", "off"), post("in-gone", "gone")],
        comments: [{ commentId: "on-gone", postId: "in-gone", communityId: "gone", userId: "in-both", content: "Hi", replies: [] }],
        reactions: [],
        subscribers: [],
        reports: [],
      },
    });
    expect(result.rejectionByCode).toEqual({});
    expect(result.counts).toMatchObject({ communitiesMerged: 3, spacesLocked: 2, spacesClosed: 2, mergedPlansOnSale: 0 });
    expect(result.warnings.filter(({ code }) => code !== "communities_merged").map(({ code, sourceId }) => `${code}:${sourceId}`).sort()).toEqual([
      "space_closed:off",
      "space_closed:planless",
    ]);

    const [school] = await runtime.db.select({ id: schema.schools.id }).from(schema.schools).where(eq(schema.schools.subdomain, "approval-school"));
    const spaces = await runtime.db.select({ id: schema.spaces.id, name: schema.spaces.name }).from(schema.spaces).where(eq(schema.spaces.schoolId, school!.id));
    expect(spaces.map(({ name }) => name).sort()).toEqual(["Archive", "Members", "Planless", "members (2)"]);
    const spaceNames = new Map(spaces.map(({ id, name }) => [id, name]));
    const member = async (userId: string) => {
      const [account] = await runtime.db.select({ id: schema.schoolAccounts.id }).from(schema.schoolAccounts).where(eq(schema.schoolAccounts.publicId, userId));
      const ids = await accessibleSpaceIds(runtime.db, school!.id, account!.id, "email");
      const [row] = await runtime.db
        .select({ status: schema.learnerMemberships.status, role: schema.learnerMemberships.role })
        .from(schema.learnerMemberships)
        .where(eq(schema.learnerMemberships.schoolAccountId, account!.id));
      return { ...row, spaces: [...ids].map((id) => spaceNames.get(id)).sort() };
    };
    expect(await member("in-both")).toEqual({ status: "active", role: "post", spaces: ["Members", "members (2)"] });
    expect(await member("only-second")).toEqual({ status: "active", role: "post", spaces: ["members (2)"] });
    expect(await member("base-moderator")).toMatchObject({ role: "moderate", spaces: ["Members", "members (2)"] });
    expect(await member("was-moderator")).toEqual({ status: "active", role: "comment", spaces: ["members (2)"] });
    expect(await member("off-member")).toEqual({ status: "active", role: "post", spaces: [] });

    // Only the base's plan is offered; in-both's and base-moderator's joined
    // one isn't, and both hold the same.
    const plans = await runtime.db
      .select({ name: schema.storefrontPlans.name, status: schema.storefrontPlans.status, isDefault: schema.storefrontPlans.isDefault })
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.schoolId, school!.id));
    expect(plans.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "base", status: "active", isDefault: true },
      { name: "base + second", status: "archived", isDefault: false },
      { name: "off", status: "archived", isDefault: false },
      { name: "second", status: "archived", isDefault: false },
    ]);
    // A deleted community's discussion stays deleted, in no space.
    const posts = await runtime.db
      .select({ publicId: schema.communityPosts.publicId, spaceId: schema.communityPosts.spaceId, deletedAt: schema.communityPosts.deletedAt })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.schoolId, school!.id));
    expect(Object.fromEntries(posts.map((row) => [row.publicId, row.spaceId ? spaceNames.get(row.spaceId) : null]))).toEqual({
      "in-base": "Members",
      "in-second": "members (2)",
      "in-off": "Archive",
      "in-gone": null,
    });
    expect(posts.filter(({ deletedAt }) => deletedAt).map(({ publicId }) => publicId)).toEqual(["in-gone"]);
    const [comment] = await runtime.db.select().from(schema.communityComments).where(eq(schema.communityComments.publicId, "on-gone"));
    expect(comment?.deletedAt).not.toBeNull();
    await runtime.close();
  });

  it("prices v0 plans in the school's currency's minor unit", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await importLegacyDomains(runtime.db, {
      clock,
      mode: "apply",
      records: [{ _id: "legacy-domain-yen", name: "yen-school", email: world.owner.email, settings: { currencyISOCode: "jpy" } }],
    });
    const result = await importLegacyCommunities(runtime.db, {
      clock,
      mode: "apply",
      exportData: {
        communities: [{ communityId: "yen-community", domain: "legacy-domain-yen", name: "Yen", enabled: true }],
        plans: [{ planId: "yen-plan", entityId: "yen-community", entityType: "community", name: "Lifetime", type: "onetime", oneTimeAmount: 1000, subscriptionMonthlyAmount: 0, archived: false, internal: false }],
        memberships: [],
        posts: [],
        comments: [],
        reactions: [],
        subscribers: [],
        reports: [],
      },
    });
    expect(result.rejectionByCode).toEqual({});
    const [plan] = await runtime.db
      .select({ amountMinor: schema.storefrontPlans.amountMinor })
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.publicId, "yen-plan"));
    // JPY has no minor unit: ¥1,000 is 1000, not 100000.
    expect(plan?.amountMinor).toBe(1000);
    await runtime.close();
  });
});
