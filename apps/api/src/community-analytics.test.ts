import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CommunityAnalytics } from "@courselit/api-contract";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  churnRate,
  dailySeries,
  monthlyRecurringMinor,
  revenuePerMember,
  weekStartOf,
  weeklySeries,
} from "./community-analytics.js";
import { migrationsFolder } from "./db/migrate.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

describe("community analytics helpers", () => {
  it("starts weeks on Monday, UTC", () => {
    expect(weekStartOf("2026-03-10")).toBe("2026-03-09"); // Tuesday
    expect(weekStartOf("2026-03-09")).toBe("2026-03-09"); // Monday
    expect(weekStartOf("2026-03-15")).toBe("2026-03-09"); // Sunday
  });

  it("fills every day and week of the period, zero when nothing happened", () => {
    expect(
      dailySeries("2026-03-08", "2026-03-10", new Map([["2026-03-09", 4]])),
    ).toEqual([
      { date: "2026-03-08", count: 0 },
      { date: "2026-03-09", count: 4 },
      { date: "2026-03-10", count: 0 },
    ]);
    expect(
      weeklySeries("2026-03-01", "2026-03-10", new Map([["2026-03-09", { posts: 2 }]])),
    ).toEqual([
      { weekStart: "2026-02-23", posts: 0, comments: 0, joins: 0, leaves: 0 },
      { weekStart: "2026-03-02", posts: 0, comments: 0, joins: 0, leaves: 0 },
      { weekStart: "2026-03-09", posts: 2, comments: 0, joins: 0, leaves: 0 },
    ]);
  });

  it("measures churn against everyone who was a member in the period", () => {
    expect(churnRate({ membersAtStart: 6, joins: 4, leaves: 1 })).toBe(0.1);
    expect(churnRate({ membersAtStart: 0, joins: 0, leaves: 0 })).toBeNull();
    // Backfilled history can leave fewer joins than leaves before a period.
    expect(churnRate({ membersAtStart: -2, joins: 1, leaves: 3 })).toBe(1);
  });

  it("counts a discount in MRR only while it still applies, and spreads yearly prices", () => {
    const base = {
      amountMinor: 1000,
      discountAmountMinor: 200,
      interval: "month" as const,
    };
    expect(
      monthlyRecurringMinor({ ...base, discountedPayments: null, paymentsMade: 9 }),
    ).toBe(800);
    expect(
      monthlyRecurringMinor({ ...base, discountedPayments: 3, paymentsMade: 2 }),
    ).toBe(800);
    expect(
      monthlyRecurringMinor({ ...base, discountedPayments: 3, paymentsMade: 3 }),
    ).toBe(1000);
    expect(
      monthlyRecurringMinor({
        amountMinor: 12000,
        discountAmountMinor: 0,
        discountedPayments: null,
        paymentsMade: 1,
        interval: "year",
      }),
    ).toBe(1000);
  });

  it("divides revenue per member, and has none without members", () => {
    expect(revenuePerMember(1000, 3)).toBe(333);
    expect(revenuePerMember(1000, 0)).toBeNull();
  });
});

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

const NOW = new Date("2026-03-10T12:00:00.000Z");

async function setUp() {
  const clock = freezeRuntimeClock(NOW);
  // Paid plans need a payment provider.
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const schoolId = world.schoolA.id;
  const schoolHeader = { "x-school-id": world.schoolA.publicId };
  const adminHeaders = { cookie: world.owner.sessionCookie, ...schoolHeader };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, schoolId));
  const communityId = community!.publicId;
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  // Start without the seeded members, so counts are only this test's.
  await runtime.db
    .delete(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.entityType, "community"),
      ),
    );
  await runtime.db.delete(schema.communityMembershipChanges);
  const createPlan = async (body: Record<string, unknown>) => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${communityId}/plans`,
      headers: adminHeaders,
      body,
    });
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const freePlanId = await createPlan({ name: "Free", kind: "free", type: "free" });
  const proPlanId = await createPlan({
    name: "Pro",
    kind: "subscription",
    type: "subscription",
    billingInterval: "month",
    subscriptionMonthlyAmount: 10,
    amountMinor: 1000,
  });
  const [general] = await runtime.db
    .select({ id: schema.spaces.id, publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(
      and(eq(schema.spaces.schoolId, schoolId), eq(schema.spaces.name, "General")),
    );

  const member = async (email: string) => {
    const signUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: schoolHeader,
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email.split("@")[0],
      },
    });
    expect(signUp.status).toBe(201);
    const headers = { cookie: learnerCookie(signUp), ...schoolHeader };
    const joined = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${communityId}/checkout`,
      headers: { ...headers, "idempotency-key": `join-${email}` },
      body: { planId: freePlanId },
    });
    expect(joined.status).toBeLessThan(300);
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    return { account: account!, headers };
  };
  const analytics = async (query = "") => {
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/communities/${communityId}/analytics${query}`,
      headers: adminHeaders,
    });
    return response as { status: number; body: CommunityAnalytics };
  };
  const forgetActivity = (schoolAccountId: string) =>
    runtime.db
      .delete(schema.communityActivityDays)
      .where(eq(schema.communityActivityDays.schoolAccountId, schoolAccountId));
  return {
    runtime,
    world,
    clock,
    schoolId,
    community: community!,
    communityId,
    freePlanId,
    proPlanId,
    general: general!,
    member,
    analytics,
    forgetActivity,
  };
}

describe.serial("GET /v1/communities/:communityId/analytics", () => {
  it("reports active members, posts, comments, top spaces, joins and leaves", async () => {
    const t = await setUp();
    const poster = await t.member("poster@example.com");
    const commenter = await t.member("commenter@example.com");
    const reactor = await t.member("reactor@example.com");
    const lurker = await t.member("lurker@example.com");
    const leaver = await t.member("leaver@example.com");
    // Signing up counts as being seen; start from a clean slate so each
    // member below is active only for what they do here.
    await t.runtime.db.delete(schema.communityActivityDays);

    const post = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${t.general.publicId}/posts`,
      headers: poster.headers,
      body: { title: "Hello", content: "First post" },
    });
    expect(post.status).toBe(201);
    const postId = (post.body as { id: string }).id;
    const comment = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers: commenter.headers,
      body: { content: "Welcome!" },
    });
    expect(comment.status).toBeLessThan(300);
    const reaction = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${t.communityId}/reactions`,
      headers: reactor.headers,
      body: { entityType: "post", entityId: postId, emoji: "🎉" },
    });
    expect(reaction.status).toBe(200);
    const [reactionRow] = await t.runtime.db.select().from(schema.communityReactions);
    expect(reactionRow!.createdAt?.toISOString()).toBe(NOW.toISOString());
    const seen = await dispatch(t.runtime, {
      method: "POST",
      path: "/v1/learner/feed/seen",
      headers: leaver.headers,
      body: {},
    });
    expect(seen.status).toBe(200);
    const left = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${t.communityId}/leave`,
      headers: leaver.headers,
      body: {},
    });
    expect(left.status).toBe(200);
    // The lurker was last active three weeks ago: monthly, not weekly.
    await t.runtime.db.insert(schema.communityActivityDays).values({
      schoolId: t.schoolId,
      schoolAccountId: lurker.account.id,
      day: "2026-02-17",
    });

    const response = await t.analytics("?range=7d");
    expect(response.status).toBe(200);
    const body = response.body;
    expect(body).toMatchObject({
      communityId: t.communityId,
      range: "7d",
      planId: null,
      members: 4,
      activeMembers: {
        daily: 4,
        weekly: 4,
        monthly: 5,
        period: { count: 4, growth: null },
      },
      posts: { count: 1, growth: null },
      comments: { count: 1, growth: null },
      joins: { count: 5, growth: null },
      leaves: { count: 1, growth: null },
      churnRate: 0.2,
      topSpaces: [
        {
          spaceId: t.general.publicId,
          name: "General",
          posts: 1,
          comments: 1,
          contributors: 2,
        },
      ],
      revenue: { amountMinor: 0, growth: 0, perMemberMinor: 0 },
      mrr: { amountMinor: 0, subscriptions: 0 },
    });
    expect(body.activeMembers.points).toHaveLength(7);
    expect(body.activeMembers.points.at(-1)).toEqual({ date: "2026-03-10", count: 4 });
    expect(body.weeks.at(-1)).toEqual({
      weekStart: "2026-03-09",
      posts: 1,
      comments: 1,
      joins: 5,
      leaves: 1,
    });
    const changes = await t.runtime.db
      .select()
      .from(schema.communityMembershipChanges)
      .where(eq(schema.communityMembershipChanges.schoolAccountId, leaver.account.id));
    expect(changes.map((row) => [row.change, row.status, row.planId])).toEqual([
      ["joined", "active", t.freePlanId],
      ["left", "expired", t.freePlanId],
    ]);
  });

  it("filters by plan and reports revenue and MRR from community payments", async () => {
    const t = await setUp();
    const free = await t.member("free@example.com");
    const pro = await t.member("pro@example.com");
    const yearly = await t.member("yearly@example.com");
    const [school] = await t.runtime.db
      .select({ currency: schema.schools.currency })
      .from(schema.schools)
      .where(eq(schema.schools.id, t.schoolId));
    const currency = (school!.currency || "USD").toUpperCase();
    const [proPlan] = await t.runtime.db
      .select()
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.publicId, t.proPlanId));
    // A yearly plan, written directly: the plan API needs a payment provider.
    const yearlyPlanId = uuidv7(t.clock);
    await t.runtime.db.insert(schema.storefrontPlans).values({
      ...proPlan!,
      id: yearlyPlanId,
      publicId: createPublicId("pln", t.clock),
      name: "Yearly",
      amountMinor: 12000,
      billingInterval: "year",
      isDefault: false,
    });

    const paidMember = async (
      account: typeof pro.account,
      plan: { id: string; publicId: string },
      price: number,
      payments: Array<{ amountMinor: number; refundedAmountMinor?: number; at: Date }>,
      addOnMinor = 0,
    ) => {
      await t.runtime.db
        .update(schema.learnerMemberships)
        .set({ paymentPlanId: plan.publicId })
        .where(eq(schema.learnerMemberships.schoolAccountId, account.id));
      const checkoutId = uuidv7(t.clock);
      await t.runtime.db.insert(schema.communityCheckoutAttempts).values({
        id: checkoutId,
        publicId: createPublicId("chk", t.clock),
        schoolId: t.schoolId,
        schoolAccountId: account.id,
        communityId: t.community.id,
        planId: plan.id,
        provider: "stripe",
        idempotencyKey: `analytics-${account.id}`,
        status: "paid",
        currency,
        amountMinor: price + addOnMinor,
        createdAt: NOW,
        updatedAt: NOW,
        completedAt: NOW,
      });
      await t.runtime.db.insert(schema.checkoutItems).values({
        id: uuidv7(t.clock),
        publicId: createPublicId("cki", t.clock),
        schoolId: t.schoolId,
        communityCheckoutId: checkoutId,
        role: "main",
        entityType: "community",
        communityId: t.community.id,
        planId: plan.id,
        currency,
        listAmountMinor: price,
        amountMinor: price,
        createdAt: NOW,
      });
      if (addOnMinor) {
        const [product] = await t.runtime.db
          .select({ id: schema.products.id })
          .from(schema.products)
          .where(eq(schema.products.schoolId, t.schoolId))
          .limit(1);
        await t.runtime.db.insert(schema.checkoutItems).values({
          id: uuidv7(t.clock),
          publicId: createPublicId("cki", t.clock),
          schoolId: t.schoolId,
          communityCheckoutId: checkoutId,
          role: "add_on",
          entityType: "product",
          productId: product!.id,
          planId: plan.id,
          currency,
          listAmountMinor: addOnMinor,
          amountMinor: addOnMinor,
          createdAt: NOW,
        });
      }
      for (const [index, payment] of payments.entries()) {
        await t.runtime.db.insert(schema.communityPayments).values({
          id: uuidv7(t.clock),
          publicId: createPublicId("pay", t.clock),
          checkoutId,
          providerPaymentId: `pi_${account.id}_${index}`,
          kind: "subscription",
          status: "succeeded",
          currency,
          amountMinor: payment.amountMinor,
          refundedAmountMinor: payment.refundedAmountMinor ?? 0,
          occurredAt: payment.at,
          createdAt: payment.at,
          updatedAt: payment.at,
        });
      }
      await t.runtime.db.insert(schema.communitySubscriptions).values({
        id: uuidv7(t.clock),
        publicId: createPublicId("sub", t.clock),
        checkoutId,
        providerSubscriptionId: `sub_${account.id}`,
        status: "active",
        createdAt: NOW,
        updatedAt: NOW,
      });
    };
    await paidMember(pro.account, { id: proPlan!.id, publicId: t.proPlanId }, 1000, [
      // Last period's payment, then this period's, partly refunded.
      { amountMinor: 1000, at: new Date("2026-03-01T00:00:00.000Z") },
      { amountMinor: 1000, refundedAmountMinor: 200, at: NOW },
    ]);
    // A yearly member who also bought a 3000 add-on: only the community's
    // share of their payment is community revenue.
    await paidMember(
      yearly.account,
      { id: yearlyPlanId, publicId: (await planPublicId(t, yearlyPlanId))! },
      12000,
      [{ amountMinor: 15000, at: NOW }],
      3000,
    );

    const all = await t.analytics("?range=7d");
    expect(all.status).toBe(200);
    expect(all.body.members).toBe(3);
    expect(all.body.revenue).toEqual({
      amountMinor: 800 + 12000,
      growth: 1180,
      perMemberMinor: Math.round(12800 / 3),
    });
    expect(all.body.mrr).toEqual({ amountMinor: 1000 + 1000, subscriptions: 2 });

    const proOnly = await t.analytics(`?range=7d&planId=${t.proPlanId}`);
    expect(proOnly.status).toBe(200);
    expect(proOnly.body).toMatchObject({
      planId: t.proPlanId,
      members: 1,
      revenue: { amountMinor: 800, growth: -20, perMemberMinor: 800 },
      mrr: { amountMinor: 1000, subscriptions: 1 },
    });
    // The free member is active, but not on the Pro plan.
    expect(proOnly.body.activeMembers.daily).toBe(1);
    expect(free.account.id).toBeTruthy();

    const unknown = await t.analytics("?planId=pln_missing");
    expect(unknown.status).toBe(404);
    const invalid = await t.analytics("?range=2w");
    expect(invalid.status).toBe(400);
  });

  it("backfills history from existing posts, sign-ins and memberships", async () => {
    const t = await setUp();
    const stayer = await t.member("stayer@example.com");
    const leaver = await t.member("leaver@example.com");
    await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${t.communityId}/leave`,
      headers: leaver.headers,
      body: {},
    });
    await t.runtime.db.delete(schema.communityActivityDays);
    await t.runtime.db.delete(schema.communityMembershipChanges);
    const migration = readFileSync(
      path.join(migrationsFolder, "0020_community_analytics.sql"),
      "utf8",
    );
    const backfill = migration
      .slice(migration.indexOf("-- Backfill"))
      .split("--> statement-breakpoint");
    for (const statement of backfill) await t.runtime.db.execute(sql.raw(statement));

    const days = await t.runtime.db.select().from(schema.communityActivityDays);
    expect(days.map((row) => row.schoolAccountId)).toEqual(
      expect.arrayContaining([stayer.account.id, leaver.account.id]),
    );
    const changes = await t.runtime.db
      .select()
      .from(schema.communityMembershipChanges)
      .where(eq(schema.communityMembershipChanges.schoolId, t.schoolId));
    const summary = changes
      .map(
        (row) =>
          `${row.schoolAccountId === stayer.account.id ? "stayer" : "leaver"} ${row.change}`,
      )
      .sort();
    expect(summary).toEqual(["leaver joined", "leaver left", "stayer joined"]);
  });

  it("is only for the school's team with analytics access", async () => {
    const t = await setUp();
    const learner = await t.member("curious@example.com");
    const response = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/communities/${t.communityId}/analytics`,
      headers: learner.headers,
    });
    expect(response.status).toBeGreaterThanOrEqual(401);
    expect(response.status).toBeLessThanOrEqual(403);
  });
});

async function planPublicId(t: Awaited<ReturnType<typeof setUp>>, id: string) {
  const [plan] = await t.runtime.db
    .select({ publicId: schema.storefrontPlans.publicId })
    .from(schema.storefrontPlans)
    .where(eq(schema.storefrontPlans.id, id));
  return plan?.publicId;
}
