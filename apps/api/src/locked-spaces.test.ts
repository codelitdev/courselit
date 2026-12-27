import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { canReplaceCommunitySubscriptions } from "./community-billing.js";
import { communityPlanChange } from "./community-commerce.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { lockedSpaceUpgrades } from "./space-access.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

describe("lockedSpaceUpgrades", () => {
  const base = {
    communityPublicId: "com_1",
    accessible: new Set<string>(["open"]),
    productSpaces: new Set<string>(["course"]),
    onSalePlanIds: new Set(["pln_paid", "pln_vip"]),
  };

  it("lists community spaces a plan on sale opens, with those plans", () => {
    const upgrades = lockedSpaceUpgrades({
      ...base,
      spaces: [
        { id: "open", showWhenLocked: true },
        { id: "vip", showWhenLocked: true },
        { id: "hidden", showWhenLocked: false },
        { id: "course", showWhenLocked: true },
        { id: "archived", showWhenLocked: true },
        { id: "product", showWhenLocked: true },
      ],
      unlocks: [
        { spaceId: "open", entityType: "community", entityId: "com_1", planIds: [] },
        {
          spaceId: "vip",
          entityType: "community",
          entityId: "com_1",
          planIds: ["pln_paid", "pln_vip", "pln_gone"],
        },
        { spaceId: "hidden", entityType: "community", entityId: "com_1", planIds: ["pln_vip"] },
        { spaceId: "course", entityType: "community", entityId: "com_1", planIds: ["pln_vip"] },
        { spaceId: "archived", entityType: "community", entityId: "com_1", planIds: ["pln_gone"] },
        { spaceId: "product", entityType: "product", entityId: "prd_1", planIds: ["pln_paid"] },
      ],
    });
    expect([...upgrades.entries()]).toEqual([["vip", ["pln_paid", "pln_vip"]]]);
  });

  it("ignores another community's unlocks", () => {
    const upgrades = lockedSpaceUpgrades({
      ...base,
      spaces: [{ id: "vip", showWhenLocked: true }],
      unlocks: [
        { spaceId: "vip", entityType: "community", entityId: "com_other", planIds: ["pln_vip"] },
      ],
    });
    expect(upgrades.size).toBe(0);
  });
});

describe("communityPlanChange", () => {
  const member = {
    status: "active" as const,
    isIncludedInPlan: false,
    paymentPlanId: "pln_free",
    subscriptionId: null,
  };
  const paid = { publicId: "pln_paid", kind: "one_time" as const };

  it("lets an active member without a subscription move to another paid plan", () => {
    expect(communityPlanChange(member, paid)).toBe("allowed");
  });

  it("treats joins, rejoins, the same plan and free plans as ordinary checkouts", () => {
    expect(communityPlanChange(null, paid)).toBe("none");
    expect(communityPlanChange({ ...member, status: "expired" }, paid)).toBe("none");
    expect(communityPlanChange({ ...member, isIncludedInPlan: true }, paid)).toBe("none");
    expect(communityPlanChange({ ...member, paymentPlanId: "pln_paid" }, paid)).toBe("none");
    expect(communityPlanChange(member, { publicId: "pln_free_2", kind: "free" })).toBe("none");
  });
});

describe("canReplaceCommunitySubscriptions", () => {
  const gateway = { name: "stripe" as const, cancelSubscription: async () => undefined };

  it("allows a move when nothing still bills", () => {
    expect(canReplaceCommunitySubscriptions([], null)).toBe(true);
  });

  it("allows a move off billing the school's gateway can cancel", () => {
    expect(canReplaceCommunitySubscriptions([{ provider: "stripe" }], gateway)).toBe(true);
  });

  it("refuses a move off billing on another gateway, or one that can't cancel", () => {
    expect(canReplaceCommunitySubscriptions([{ provider: "razorpay" }], gateway)).toBe(false);
    expect(
      canReplaceCommunitySubscriptions([{ provider: "stripe" }], { name: "stripe" }),
    ).toBe(false);
    expect(canReplaceCommunitySubscriptions([{ provider: "stripe" }], null)).toBe(false);
  });
});

type Setup = {
  runtime: Runtime;
  provider: MemoryPaymentProvider;
  world: SeededWorld;
  adminHeaders: Record<string, string>;
  learnerHeaders: Record<string, string>;
  communityId: string;
  freePlanId: string;
  paidPlanId: string;
  vipSpaceId: string;
  email: string;
};

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

/** A community with a free and a paid plan, a space only the paid one opens,
 * and a learner who joined on the free plan. */
async function setUp(): Promise<Setup> {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const communityId = community!.publicId;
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
  const paidPlanId = await createPlan({
    name: "Pro",
    kind: "one_time",
    type: "onetime",
    oneTimeAmount: 50,
    amountMinor: 5000,
  });
  const vip = await dispatch(runtime, {
    method: "POST",
    path: "/v1/spaces",
    headers: adminHeaders,
    body: {
      name: "Pro lounge",
      description: "Office hours for Pro members",
      unlocks: [{ entityType: "community", entityId: communityId, planIds: [paidPlanId] }],
    },
  });
  expect(vip.status).toBe(201);
  expect(vip.body).toMatchObject({ showWhenLocked: true });
  const vipSpaceId = (vip.body as { id: string }).id;
  const email = "free-member@example.com";
  const signUp = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: "Free Member",
    },
  });
  const learnerHeaders = {
    cookie: learnerCookie(signUp),
    "x-school-id": world.schoolA.publicId,
  };
  const join = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/communities/${communityId}/checkout`,
    headers: { ...learnerHeaders, "idempotency-key": "join-free" },
    body: { planId: freePlanId },
  });
  expect(join.status).toBe(201);
  return {
    runtime,
    provider,
    world,
    adminHeaders,
    learnerHeaders,
    communityId,
    freePlanId,
    paidPlanId,
    vipSpaceId,
    email,
  };
}

type SpacesBody = {
  items: Array<{ id: string; name: string }>;
  locked: Array<Record<string, unknown>>;
};

async function learnerSpaces(setup: Setup): Promise<SpacesBody> {
  const response = await dispatch(setup.runtime, {
    method: "GET",
    path: "/v1/learner/spaces",
    headers: setup.learnerHeaders,
  });
  expect(response.status).toBe(200);
  return response.body as SpacesBody;
}

async function communityMembership(setup: Setup) {
  const [row] = await setup.runtime.db
    .select({ membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.schoolAccounts.email, setup.email),
        eq(schema.learnerMemberships.entityType, "community"),
      ),
    );
  return row!.membership;
}

describe.serial("plan-locked spaces (#985)", () => {
  it("lists a space the member's plan doesn't open, locked, without its posts", async () => {
    const setup = await setUp();
    const post = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/spaces/${setup.vipSpaceId}/posts`,
      headers: setup.adminHeaders,
      body: { title: "Pro-only secret", content: "Only Pro members read this." },
    });
    expect(post.status).toBe(201);
    const postId = (post.body as { id: string }).id;

    const spaces = await learnerSpaces(setup);
    expect(spaces.items.map((space) => space.id)).not.toContain(setup.vipSpaceId);
    expect(spaces.locked).toEqual([
      {
        id: setup.vipSpaceId,
        name: "Pro lounge",
        slug: expect.any(String),
        description: "Office hours for Pro members",
        logo: expect.any(String),
        featuredImage: null,
        position: expect.any(Number),
        communityId: setup.communityId,
        upgradePlanIds: [setup.paidPlanId],
      },
    ]);

    // Listing it opens nothing: its posts stay out of reach.
    const opened = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/learner/spaces/${setup.vipSpaceId}/posts/${postId}`,
      headers: setup.learnerHeaders,
    });
    expect(opened.status).toBe(404);
    const feed = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/learner/feed?spaceId=${setup.vipSpaceId}`,
      headers: setup.learnerHeaders,
    });
    expect(JSON.stringify(feed.body)).not.toContain("Pro-only secret");
    const everything = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/feed",
      headers: setup.learnerHeaders,
    });
    expect(JSON.stringify(everything.body)).not.toContain("Pro-only secret");
    const follow = await dispatch(setup.runtime, {
      method: "PUT",
      path: `/v1/learner/spaces/${setup.vipSpaceId}/follow`,
      headers: setup.learnerHeaders,
    });
    expect(follow.status).toBe(404);
    const write = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${setup.vipSpaceId}/posts`,
      headers: setup.learnerHeaders,
      body: { title: "Let me in", content: "Hello" },
    });
    expect(write.status).toBe(404);
  });

  it("keeps a locked space's posts and comments closed by their own links too", async () => {
    const setup = await setUp();
    const { runtime, world } = setup;
    const now = runtime.clock.now();
    const postId = uuidv7(runtime.clock);
    const [space] = await runtime.db
      .select()
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, setup.vipSpaceId));
    const membership = await communityMembership(setup);
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.publicId, setup.communityId));
    const [author] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.email, world.owner.email),
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        ),
      );
    await runtime.db.insert(schema.communityPosts).values({
      id: postId,
      publicId: "pst_vip",
      schoolId: world.schoolA.id,
      communityId: community!.id,
      spaceId: space!.id,
      schoolAccountId: author!.id,
      title: "Pro notes",
      content: "Only for Pro",
      createdAt: now,
      updatedAt: now,
    });
    await runtime.db.insert(schema.communityComments).values({
      id: uuidv7(runtime.clock),
      publicId: "cmt_vip",
      schoolId: world.schoolA.id,
      communityId: community!.id,
      postId,
      schoolAccountId: membership.schoolAccountId,
      content: "Written while on Pro",
      createdAt: now,
      updatedAt: now,
    });
    const call = (method: string, path: string, body?: Record<string, unknown>) =>
      dispatch(runtime, { method, path, headers: setup.learnerHeaders, body });
    const posts = "/v1/learner/community-posts/pst_vip";
    const report = { contentType: "post", contentId: "pst_vip", reason: "Spam" };
    const attempts = () =>
      Promise.all([
        call("GET", posts),
        call("GET", `${posts}/comments`),
        call("POST", `${posts}/comments`, { content: "Hi" }),
        call("PATCH", "/v1/learner/community-comments/cmt_vip", { content: "Changed" }),
        call("POST", `${posts}/subscription`, { subscribed: true }),
        call("POST", `/v1/learner/communities/${setup.communityId}/reports`, report),
      ]).then((responses) => responses.map((response) => response.status));

    expect(await attempts()).toEqual([403, 403, 403, 403, 403, 404]);
    // Unfollowing is always possible.
    expect((await call("POST", `${posts}/subscription`, { subscribed: false })).status).toBe(200);

    // On the plan that opens the space, all of it works.
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ paymentPlanId: setup.paidPlanId })
      .where(eq(schema.learnerMemberships.id, membership.id));
    expect((await attempts()).every((status) => status < 300)).toBe(true);
  });

  it("hides a locked space the school chose not to show", async () => {
    const setup = await setUp();
    const updated = await dispatch(setup.runtime, {
      method: "PATCH",
      path: `/v1/spaces/${setup.vipSpaceId}`,
      headers: setup.adminHeaders,
      body: { showWhenLocked: false },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ showWhenLocked: false });
    expect((await learnerSpaces(setup)).locked).toEqual([]);
  });

  it("lists nothing locked to people who aren't members, or once the plan is archived", async () => {
    const setup = await setUp();
    const signUp = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": setup.world.schoolA.publicId },
      body: {
        schoolId: setup.world.schoolA.publicId,
        email: "visitor@example.com",
        password: "learner-password-1",
        name: "Visitor",
      },
    });
    const visitor = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/spaces",
      headers: { cookie: learnerCookie(signUp), "x-school-id": setup.world.schoolA.publicId },
    });
    expect(visitor.body).toMatchObject({ items: [], locked: [] });

    await setup.runtime.db
      .update(schema.storefrontPlans)
      .set({ status: "archived" })
      .where(eq(schema.storefrontPlans.publicId, setup.paidPlanId));
    expect((await learnerSpaces(setup)).locked).toEqual([]);
  });

  it("lets the member upgrade without losing access while they pay, then opens the space", async () => {
    const setup = await setUp();
    const before = await communityMembership(setup);
    expect(before).toMatchObject({ status: "active", paymentPlanId: setup.freePlanId });

    const checkout = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${setup.communityId}/checkout`,
      headers: { ...setup.learnerHeaders, "idempotency-key": "upgrade-pro" },
      body: { planId: setup.paidPlanId },
    });
    expect(checkout.status).toBe(201);
    const checkoutId = (checkout.body as { id: string }).id;
    // Still a member on the free plan until the payment lands.
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.freePlanId,
      role: before.role,
    });
    expect((await learnerSpaces(setup)).locked).toHaveLength(1);

    const paid = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/storefront/webhooks/stripe",
      headers: { "stripe-event-id": "evt-upgrade-paid" },
      rawBody: JSON.stringify({
        type: "payment.succeeded",
        data: {
          payment_id: "pi_upgrade",
          amount: 5000,
          currency: "USD",
          metadata: { courselit_community_checkout_id: checkoutId },
        },
      }),
    });
    expect(paid.status).toBe(200);
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.paidPlanId,
      role: before.role,
    });
    const spaces = await learnerSpaces(setup);
    expect(spaces.items.map((space) => space.id)).toContain(setup.vipSpaceId);
    expect(spaces.locked).toEqual([]);
  });

  it("keeps the member on their plan when the upgrade payment fails", async () => {
    const setup = await setUp();
    const checkout = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${setup.communityId}/checkout`,
      headers: { ...setup.learnerHeaders, "idempotency-key": "upgrade-fails" },
      body: { planId: setup.paidPlanId },
    });
    expect(checkout.status).toBe(201);
    const failed = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/storefront/webhooks/stripe",
      headers: { "stripe-event-id": "evt-upgrade-failed" },
      rawBody: JSON.stringify({
        type: "payment.failed",
        data: {
          payment_id: "pi_upgrade_failed",
          metadata: {
            courselit_community_checkout_id: (checkout.body as { id: string }).id,
          },
        },
      }),
    });
    expect(failed.status).toBe(200);
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.freePlanId,
    });
  });
});

async function deliver(setup: Setup, eventId: string, type: string, data: Record<string, unknown>) {
  const response = await dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": eventId },
    rawBody: JSON.stringify({ type, data }),
  });
  expect(response.status).toBe(200);
}

async function checkout(setup: Setup, planId: string, key: string) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/checkout`,
    headers: { ...setup.learnerHeaders, "idempotency-key": key },
    body: { planId },
  });
}

const RECURRING_PLANS = {
  subscription: {
    name: "Monthly",
    kind: "subscription",
    type: "subscription",
    subscriptionMonthlyAmount: 10,
    amountMinor: 1000,
    billingInterval: "month",
    providerProductId: "community-monthly",
  },
  installment: {
    name: "Three payments",
    kind: "installment",
    amountMinor: 3000,
    billingInterval: "month",
    installmentCount: 3,
    providerProductId: "community-installments",
  },
} as const;

/** Moves the free member onto a paid recurring plan, billed as `sub_old`. */
async function onRecurringPlan(setup: Setup, kind: "subscription" | "installment") {
  const plan = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/communities/${setup.communityId}/plans`,
    headers: setup.adminHeaders,
    body: RECURRING_PLANS[kind],
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  const started = await checkout(setup, planId, `join-${kind}`);
  expect(started.status).toBe(201);
  const checkoutId = (started.body as { id: string }).id;
  await deliver(setup, `evt-${kind}-paid`, "payment.succeeded", {
    payment_id: `pi_${kind}_1`,
    subscription_id: "sub_old",
    invoice_id: `in_${kind}_1`,
    amount: RECURRING_PLANS[kind].amountMinor,
    currency: "USD",
    metadata: { courselit_community_checkout_id: checkoutId },
  });
  expect(await communityMembership(setup)).toMatchObject({
    status: "active",
    paymentPlanId: planId,
    subscriptionId: "sub_old",
  });
  return { planId, checkoutId, amountMinor: RECURRING_PLANS[kind].amountMinor };
}

async function subscriptionRow(setup: Setup, providerSubscriptionId: string) {
  const [row] = await setup.runtime.db
    .select()
    .from(schema.communitySubscriptions)
    .where(eq(schema.communitySubscriptions.providerSubscriptionId, providerSubscriptionId));
  return row!;
}

async function auditActions(setup: Setup, resourceId: string) {
  const rows = await setup.runtime.db
    .select({ action: schema.auditEvents.action })
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.resourceId, resourceId));
  return rows.map((row) => row.action);
}

async function cancelFailedNotifications(setup: Setup) {
  return setup.runtime.db
    .select()
    .from(schema.notifications)
    .where(eq(schema.notifications.type, "plan_change_cancel_failed"));
}

/** Starts and pays the one-time Pro upgrade. */
async function upgradeToPro(setup: Setup, key = "upgrade-pro") {
  const started = await checkout(setup, setup.paidPlanId, key);
  expect(started.status).toBe(201);
  const checkoutId = (started.body as { id: string }).id;
  await deliver(setup, `evt-${key}-paid`, "payment.succeeded", {
    payment_id: `pi_${key}`,
    amount: 5000,
    currency: "USD",
    metadata: { courselit_community_checkout_id: checkoutId },
  });
  return checkoutId;
}

describe.serial("upgrading from a subscription or installment plan", () => {
  for (const kind of ["subscription", "installment"] as const) {
    it(`moves a member off a ${kind} and cancels it once the new plan is paid`, async () => {
      const setup = await setUp();
      const old = await onRecurringPlan(setup, kind);
      const before = await communityMembership(setup);

      const started = await checkout(setup, setup.paidPlanId, "upgrade-pro");
      expect(started.status).toBe(201);
      // Nothing is cancelled, and the member stays on their plan, until the
      // new payment lands.
      expect(setup.provider.cancellations).toEqual([]);
      expect(await communityMembership(setup)).toMatchObject({
        status: "active",
        paymentPlanId: old.planId,
        subscriptionId: "sub_old",
      });

      await deliver(setup, "evt-upgrade-paid", "payment.succeeded", {
        payment_id: "pi_upgrade",
        amount: 5000,
        currency: "USD",
        metadata: { courselit_community_checkout_id: (started.body as { id: string }).id },
      });
      expect(await communityMembership(setup)).toMatchObject({
        status: "active",
        paymentPlanId: setup.paidPlanId,
        subscriptionId: null,
        role: before.role,
      });
      // Cancelled at once, not at the end of the period.
      expect(setup.provider.cancellations).toEqual([{ id: "sub_old", atPeriodEnd: false }]);
      const replaced = await subscriptionRow(setup, "sub_old");
      expect(replaced.status).toBe("cancelled");
      expect(replaced.supersededByCheckoutId).not.toBeNull();
      expect(await auditActions(setup, replaced.publicId)).toContain(
        "community_subscription.replaced",
      );
      expect((await learnerSpaces(setup)).items.map((space) => space.id)).toContain(
        setup.vipSpaceId,
      );

      // The old subscription's own end never touches the new membership.
      await deliver(setup, "evt-old-cancelled", "subscription.cancelled", {
        subscription_id: "sub_old",
      });
      await deliver(setup, "evt-old-expired", "subscription.expired", {
        subscription_id: "sub_old",
      });
      expect(await communityMembership(setup)).toMatchObject({
        status: "active",
        paymentPlanId: setup.paidPlanId,
      });
      // A duplicate of the upgrade's payment cancels nothing twice.
      await deliver(setup, "evt-upgrade-paid-again", "payment.succeeded", {
        payment_id: "pi_upgrade",
        amount: 5000,
        currency: "USD",
        metadata: { courselit_community_checkout_id: (started.body as { id: string }).id },
      });
      expect(setup.provider.cancellations).toHaveLength(1);
      expect(await cancelFailedNotifications(setup)).toEqual([]);
    });
  }

  it("keeps the member on the new plan and tells the school once when the old one won't cancel", async () => {
    const setup = await setUp();
    const old = await onRecurringPlan(setup, "subscription");
    setup.provider.failCancellations = true;
    const upgradeId = await upgradeToPro(setup);

    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.paidPlanId,
    });
    const replaced = await subscriptionRow(setup, "sub_old");
    expect(replaced.status).toBe("active");
    expect(replaced.supersededByCheckoutId).not.toBeNull();
    expect(await auditActions(setup, replaced.publicId)).toEqual([
      "community_subscription.cancel_failed",
    ]);
    const alerts = await cancelFailedNotifications(setup);
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]!.body).toContain("sub_old");
    expect(alerts[0]!.body).toContain("Pro");

    // The old subscription still renews at the gateway: the charge is
    // recorded, but neither it nor the subscription's events move the member
    // back to the old plan or end the membership.
    await deliver(setup, "evt-old-renewed", "payment.succeeded", {
      payment_id: "pi_old_renewal",
      subscription_id: "sub_old",
      invoice_id: "in_old_renewal",
      amount: old.amountMinor,
      currency: "USD",
      metadata: { courselit_community_checkout_id: old.checkoutId },
    });
    await deliver(setup, "evt-old-active", "subscription.active", {
      subscription_id: "sub_old",
    });
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.paidPlanId,
      subscriptionId: null,
    });
    const [renewal] = await setup.runtime.db
      .select()
      .from(schema.communityPayments)
      .where(eq(schema.communityPayments.providerPaymentId, "pi_old_renewal"));
    expect(renewal).toMatchObject({ status: "succeeded", amountMinor: old.amountMinor });
    // Retrying doesn't alert the team again.
    expect(await cancelFailedNotifications(setup)).toHaveLength(alerts.length);

    // Once the gateway recovers, the next event for the upgrade cancels it.
    setup.provider.failCancellations = false;
    await deliver(setup, "evt-upgrade-retry", "payment.succeeded", {
      payment_id: "pi_upgrade-pro",
      amount: 5000,
      currency: "USD",
      metadata: { courselit_community_checkout_id: upgradeId },
    });
    expect((await subscriptionRow(setup, "sub_old")).status).toBe("cancelled");
    await deliver(setup, "evt-old-expired", "subscription.expired", {
      subscription_id: "sub_old",
    });
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: setup.paidPlanId,
    });
  });

  it("changes nothing when the upgrade payment fails", async () => {
    const setup = await setUp();
    const old = await onRecurringPlan(setup, "subscription");
    const started = await checkout(setup, setup.paidPlanId, "upgrade-fails");
    expect(started.status).toBe(201);
    await deliver(setup, "evt-upgrade-failed", "payment.failed", {
      payment_id: "pi_upgrade_failed",
      metadata: { courselit_community_checkout_id: (started.body as { id: string }).id },
    });
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: old.planId,
      subscriptionId: "sub_old",
    });
    expect(setup.provider.cancellations).toEqual([]);
    expect(await subscriptionRow(setup, "sub_old")).toMatchObject({
      status: "active",
      supersededByCheckoutId: null,
    });
  });

  it("moves to another subscription only once it is paid, then links it", async () => {
    const setup = await setUp();
    const old = await onRecurringPlan(setup, "subscription");
    const yearly = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${setup.communityId}/plans`,
      headers: setup.adminHeaders,
      body: {
        ...RECURRING_PLANS.subscription,
        name: "Premium",
        subscriptionMonthlyAmount: 100,
        amountMinor: 10000,
        providerProductId: "community-premium",
      },
    });
    expect(yearly.status).toBe(201);
    const yearlyId = (yearly.body as { id: string }).id;
    const started = await checkout(setup, yearlyId, "upgrade-yearly");
    expect(started.status).toBe(201);
    const checkoutId = (started.body as { id: string }).id;

    // The gateway reports the new subscription before its payment.
    await deliver(setup, "evt-new-active", "subscription.active", {
      subscription_id: "sub_new",
      metadata: { courselit_community_checkout_id: checkoutId },
    });
    expect(await communityMembership(setup)).toMatchObject({
      paymentPlanId: old.planId,
      subscriptionId: "sub_old",
    });
    expect(setup.provider.cancellations).toEqual([]);

    await deliver(setup, "evt-new-paid", "payment.succeeded", {
      payment_id: "pi_yearly",
      subscription_id: "sub_new",
      amount: 10000,
      currency: "USD",
      metadata: { courselit_community_checkout_id: checkoutId },
    });
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: yearlyId,
      subscriptionId: "sub_new",
    });
    expect(setup.provider.cancellations).toEqual([{ id: "sub_old", atPeriodEnd: false }]);
    expect((await subscriptionRow(setup, "sub_new")).status).toBe("active");
  });

  it("refuses a move off billing on a gateway the school no longer uses", async () => {
    const setup = await setUp();
    const old = await onRecurringPlan(setup, "subscription");
    await setup.runtime.db
      .update(schema.communityCheckoutAttempts)
      .set({ provider: "razorpay" })
      .where(eq(schema.communityCheckoutAttempts.publicId, old.checkoutId));
    const refused = await checkout(setup, setup.paidPlanId, "upgrade-other-gateway");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "plan_change_unavailable" } });
  });
});

describe.serial("upgrading to a plan that includes fewer products", () => {
  async function createCourse(setup: Setup, title: string) {
    const product = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/products",
      headers: setup.adminHeaders,
      body: { kind: "course", title, description: "" },
    });
    expect(product.status).toBe(201);
    const id = (product.body as { id: string }).id;
    await setup.runtime.db
      .update(schema.products)
      .set({ status: "published" })
      .where(eq(schema.products.publicId, id));
    return id;
  }

  it("tells the member and the team which products they lost", async () => {
    const setup = await setUp();
    const kept = await createCourse(setup, "Kept course");
    const lost = await createCourse(setup, "Lost course");
    const alsoBought = await createCourse(setup, "Also granted course");
    // The member's own access to one of them doesn't depend on the plan.
    const granted = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/memberships",
      headers: setup.adminHeaders,
      body: { productId: alsoBought, email: setup.email, name: "Free Member" },
    });
    expect(granted.status).toBe(201);
    const membership = await communityMembership(setup);
    for (const [index, productId] of [kept, lost, alsoBought].entries()) {
      await setup.runtime.db.insert(schema.learnerMemberships).values({
        ...membership,
        id: crypto.randomUUID(),
        publicId: `mem_included_${index}`,
        entityType: "product",
        entityId: productId,
        parentMembershipId: membership.id,
        isIncludedInPlan: true,
        role: null,
      });
    }
    await setup.runtime.db
      .update(schema.storefrontPlans)
      .set({ includedProducts: [kept] })
      .where(eq(schema.storefrontPlans.publicId, setup.paidPlanId));

    await upgradeToPro(setup);

    const jobs = await setup.runtime.db.select().from(schema.integrationOutboxJobs);
    const receipt = jobs
      .map((job) => job.payload as { idempotencyKey?: string; to?: string; text?: string })
      .find((job) => job.to === setup.email && job.text?.includes("$50.00"));
    expect(receipt?.text).toContain("Included with your plan: Kept course");
    expect(receipt?.text).toContain("No longer included with your plan: Lost course\n");
    expect(receipt?.text).not.toContain("Also granted course");
  });
});
