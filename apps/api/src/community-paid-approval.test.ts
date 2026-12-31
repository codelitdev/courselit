import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { communityRejectionNotice } from "./communities.js";
import { communityJoinStatus } from "./community-commerce.js";
import * as schema from "./db/schema/index.js";
import { stripeRefundTarget, type RefundPaymentInput } from "./payments.js";
import { alertAmount, installmentPayment, saleAlertText } from "./purchase-notifications.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

/** A provider whose refunds can be made to fail, like a provider outage. */
class RefundingPaymentProvider extends MemoryPaymentProvider {
  failRefunds = false;

  override async refundPayment(input: RefundPaymentInput): Promise<void> {
    if (this.failRefunds) throw new Error("provider_down");
    await super.refundPayment(input);
  }
}

type Setup = {
  runtime: Runtime;
  world: SeededWorld;
  provider: RefundingPaymentProvider;
  adminHeaders: Record<string, string>;
  learnerHeaders: Record<string, string>;
  communityId: string;
  planId: string;
  email: string;
};

const SUBSCRIPTION_ID = "sub_awaiting_approval";

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

/** A community that approves its members, with a monthly plan, and a learner. */
async function setUp(): Promise<Setup> {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  const provider = new RefundingPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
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
  expect(
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/communities/${communityId}`,
      headers: adminHeaders,
      body: { autoAcceptMembers: false },
    }),
  ).toMatchObject({ status: 200 });
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${communityId}/plans`,
    headers: adminHeaders,
    body: {
      name: "Monthly access",
      kind: "subscription",
      type: "subscription",
      subscriptionMonthlyAmount: 10,
      amountMinor: 1000,
      billingInterval: "month",
      providerProductId: "community-monthly",
    },
  });
  expect(plan.status).toBe(201);
  const email = "paid-applicant@example.com";
  const signUp = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: "Paid Applicant",
    },
  });
  return {
    runtime,
    world,
    provider,
    adminHeaders,
    learnerHeaders: {
      cookie: learnerCookie(signUp),
      "x-school-id": world.schoolA.publicId,
    },
    communityId,
    planId: (plan.body as { id: string }).id,
    email,
  };
}

function startCheckout(setup: Setup, joiningReason?: string) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/checkout`,
    headers: { ...setup.learnerHeaders, "idempotency-key": `paid-${joiningReason ?? "none"}` },
    body: { planId: setup.planId, ...(joiningReason === undefined ? {} : { joiningReason }) },
  });
}

function webhook(setup: Setup, eventId: string, type: string, data: Record<string, unknown>) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": eventId },
    rawBody: JSON.stringify({ type, data }),
  });
}

function paid(checkoutId: string, paymentId: string) {
  return {
    payment_id: paymentId,
    subscription_id: SUBSCRIPTION_ID,
    amount: 1000,
    currency: "USD",
    metadata: { courselit_community_checkout_id: checkoutId },
  };
}

/** The learner asks to join on the paid plan and pays. */
async function payToJoin(setup: Setup) {
  const checkout = await startCheckout(setup, "  I run a pixel-art studio  ");
  expect(checkout.status).toBe(201);
  const checkoutId = (checkout.body as { id: string }).id;
  expect(
    await webhook(setup, "evt-first-payment", "payment.succeeded", paid(checkoutId, "pi_first")),
  ).toMatchObject({ status: 200 });
  return checkoutId;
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
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    );
  return row!.membership;
}

async function learnerSpaces(setup: Setup) {
  const spaces = await dispatch(setup.runtime, {
    method: "GET",
    path: "/v1/learner/spaces",
    headers: setup.learnerHeaders,
  });
  return (spaces.body as { items?: unknown[] }).items?.length ?? 0;
}

async function emailsTo(setup: Setup, email: string) {
  const jobs = await setup.runtime.db.select().from(schema.integrationOutboxJobs);
  return jobs
    .map((job) => job.payload as SendSchoolEmailPayload)
    .filter((payload) => payload?.to === email);
}

async function staffNotifications(setup: Setup) {
  return setup.runtime.db
    .select({ type: schema.notifications.type, title: schema.notifications.title })
    .from(schema.notifications)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
    )
    .where(eq(schema.schoolAccounts.email, setup.world.owner.email));
}

async function learnerNotifications(setup: Setup) {
  return setup.runtime.db
    .select({
      type: schema.notifications.type,
      title: schema.notifications.title,
      body: schema.notifications.body,
      href: schema.notifications.href,
    })
    .from(schema.notifications)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
    )
    .where(eq(schema.schoolAccounts.email, setup.email));
}

async function rejectionNotices(setup: Setup) {
  return (await learnerNotifications(setup)).filter(
    (row) => row.type === "community_membership_rejected",
  );
}

async function communityName(setup: Setup) {
  const [community] = await setup.runtime.db
    .select({ name: schema.communities.name })
    .from(schema.communities)
    .where(eq(schema.communities.publicId, setup.communityId));
  return community!.name;
}

function decide(setup: Setup, membershipId: string, body: Record<string, unknown>) {
  return dispatch(setup.runtime, {
    method: "PATCH",
    path: `/v1/community-memberships/${membershipId}`,
    headers: setup.adminHeaders,
    body,
  });
}

describe("communityJoinStatus", () => {
  it("lets everyone in when the community auto-accepts, and invitees always", () => {
    expect(communityJoinStatus({ autoAcceptMembers: true })).toBe("active");
    expect(
      communityJoinStatus({ autoAcceptMembers: false, invited: true, previousStatus: "rejected" }),
    ).toBe("active");
  });

  it("holds new joins, paid or not, for approval", () => {
    expect(communityJoinStatus({ autoAcceptMembers: false })).toBe("pending");
    expect(communityJoinStatus({ autoAcceptMembers: false, previousStatus: "pending" })).toBe(
      "pending",
    );
    expect(communityJoinStatus({ autoAcceptMembers: false, previousStatus: "expired" })).toBe(
      "pending",
    );
  });

  it("keeps approved members in and rejected requests out", () => {
    expect(communityJoinStatus({ autoAcceptMembers: false, previousStatus: "active" })).toBe(
      "active",
    );
    expect(
      communityJoinStatus({ autoAcceptMembers: false, previousStatus: "payment_failed" }),
    ).toBe("active");
    expect(communityJoinStatus({ autoAcceptMembers: false, previousStatus: "rejected" })).toBe(
      "rejected",
    );
    expect(communityJoinStatus({ autoAcceptMembers: true, previousStatus: "rejected" })).toBe(
      "rejected",
    );
  });
});

describe("stripeRefundTarget", () => {
  it("refunds payment intents and charges", () => {
    expect(stripeRefundTarget("pi_123")).toEqual({ field: "payment_intent", id: "pi_123" });
    expect(stripeRefundTarget("ch_123")).toEqual({ field: "charge", id: "ch_123" });
  });

  it("refuses ids it cannot refund", () => {
    expect(() => stripeRefundTarget("in_123")).toThrow("stripe_refund_unsupported_payment");
  });
});

describe("communityRejectionNotice", () => {
  const { t } = createLearnerTranslator("en");

  it("names the community and links to the dashboard when nothing was refunded", () => {
    expect(communityRejectionNotice(t, { communityName: "Pixel Club", refunded: false })).toEqual({
      type: "community_membership_rejected",
      title: "Community membership request declined",
      body: "Your request to join Pixel Club was declined.",
      href: "/dashboard",
    });
  });

  it("adds the reason and the refund, and links to purchases", () => {
    expect(
      communityRejectionNotice(t, {
        communityName: "Pixel Club",
        reason: "  Studio members only  ",
        refunded: true,
      }),
    ).toMatchObject({
      body: "Your request to join Pixel Club was declined. Reason: Studio members only. Your payment has been refunded.",
      href: "/dashboard/account/purchases",
    });
  });

  it("falls back to a generic sentence without a community name", () => {
    expect(
      communityRejectionNotice(t, { communityName: " ", reason: null, refunded: false }).body,
    ).toBe("Your request to join the community was declined.");
  });

  it("is translated", () => {
    const notice = communityRejectionNotice(createLearnerTranslator("de").t, {
      communityName: "Pixel Club",
      reason: "Nein!",
      refunded: true,
    });
    expect(notice.title).toBe("Community-Mitgliedschaftsanfrage abgelehnt");
    expect(notice.body).toContain("Begründung: Nein! Deine");
    expect(notice.body).toContain("Deine Zahlung wurde erstattet.");
  });
});

describe("saleAlertText", () => {
  const community = {
    resourceType: "community" as const,
    title: "Makers",
    planName: "Monthly",
  };

  it("calls a paid join awaiting approval a request, not a new member", () => {
    const alert = saleAlertText({ ...community, awaitingApproval: true }, "Ada", "$10.00");
    expect(alert.title).toBe("New paid join request: Makers");
    expect(alert.body).toContain("waiting for your approval");
    expect(alert.body).toContain("refunds the payment");
  });

  it("keeps the new member and new sale alerts", () => {
    expect(saleAlertText({ ...community, awaitingApproval: false }, "Ada", "$10.00").title).toBe(
      "New paid member: Makers",
    );
    expect(
      saleAlertText(
        { resourceType: "product", title: "Course", planName: "Once", awaitingApproval: false },
        "Ada",
        "$10.00",
      ).title,
    ).toBe("New sale: Course");
  });
});

describe.serial("paid joins to a community that approves its members", () => {
  it("asks for the joining answer on paid plans too", async () => {
    const setup = await setUp();
    const missing = await startCheckout(setup);
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({ details: { reason: "joining_reason_required" } });
    await setup.runtime.close();
  });

  it("holds the paid member as a request with their answer until approved", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);

    const membership = await communityMembership(setup);
    expect(membership.status).toBe("pending");
    expect(membership.role).toBe("comment");
    expect(membership.joiningReason).toBe("I run a pixel-art studio");
    expect(membership.subscriptionId).toBe(SUBSCRIPTION_ID);
    expect(await learnerSpaces(setup)).toBe(0);

    const checkout = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/learner/community-checkouts/${checkoutId}`,
      headers: setup.learnerHeaders,
    });
    expect(checkout).toMatchObject({ status: 200, body: { status: "paid" } });

    // The team hears about a paid request, once, and not about a new member.
    const notifications = await staffNotifications(setup);
    expect(notifications.map((row) => row.title)).toContain(
      "New paid join request: School A Community",
    );
    expect(notifications.some((row) => row.title.startsWith("New paid member"))).toBe(false);
    expect(notifications.some((row) => row.type === "community_joined")).toBe(false);
    expect(
      notifications.filter((row) => row.title.startsWith("New paid join request")),
    ).toHaveLength(1);

    // The receipt says the request is waiting, not that they have access.
    const receipts = (await emailsTo(setup, setup.email)).filter((payload) =>
      payload.idempotencyKey?.startsWith("receipt:"),
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.text).toContain("waiting for approval");
    expect(receipts[0]!.text).not.toContain("You now have access");

    // Staff see the request with the answer and that it has paid.
    const list = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/communities/${setup.communityId}/members?status=pending`,
      headers: setup.adminHeaders,
    });
    expect(list.status).toBe(200);
    expect((list.body as { items: unknown[] }).items).toEqual([
      expect.objectContaining({
        id: membership.publicId,
        status: "pending",
        joiningReason: "I run a pixel-art studio",
        paymentReceived: true,
      }),
    ]);

    // A renewal and a subscription update don't let the request in.
    expect(
      await webhook(setup, "evt-renewal", "payment.succeeded", paid(checkoutId, "pi_second")),
    ).toMatchObject({ status: 200 });
    expect(
      await webhook(setup, "evt-sub-updated", "subscription.updated", {
        subscription_id: SUBSCRIPTION_ID,
        metadata: { courselit_community_checkout_id: checkoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(await learnerSpaces(setup)).toBe(0);

    // Approving lets them in.
    expect(await decide(setup, membership.publicId, { status: "active" })).toMatchObject({
      status: 200,
    });
    expect((await communityMembership(setup)).status).toBe("active");
    expect(await learnerSpaces(setup)).toBeGreaterThan(0);
    expect(setup.provider.refunds).toHaveLength(0);
    expect(setup.provider.cancelledSubscriptions).toHaveLength(0);
    await setup.runtime.close();
  });

  it("refunds and cancels the subscription when staff reject a paid request", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);
    const membership = await communityMembership(setup);

    const rejected = await decide(setup, membership.publicId, {
      status: "rejected",
      rejectionReason: "Members only from the studio",
    });
    expect(rejected.status).toBe(200);
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({
        providerPaymentId: "pi_first",
        amountMinor: 1000,
        currency: "USD",
      }),
    ]);
    expect(setup.provider.cancelledSubscriptions).toEqual([SUBSCRIPTION_ID]);
    expect((await communityMembership(setup)).status).toBe("rejected");
    // The learner is told, with the reason and the refund.
    const name = await communityName(setup);
    expect(await rejectionNotices(setup)).toEqual([
      {
        type: "community_membership_rejected",
        title: "Community membership request declined",
        body: `Your request to join ${name} was declined. Reason: Members only from the studio. Your payment has been refunded.`,
        href: "/dashboard/account/purchases",
      },
    ]);
    expect(
      (await emailsTo(setup, setup.email)).some((payload) =>
        JSON.stringify(payload).includes("Community membership request declined"),
      ),
    ).toBe(true);
    const [payment] = await setup.runtime.db
      .select()
      .from(schema.communityPayments)
      .where(eq(schema.communityPayments.providerPaymentId, "pi_first"));
    expect(payment).toMatchObject({ status: "refunded", refundedAmountMinor: 1000 });
    const [attempt] = await setup.runtime.db
      .select()
      .from(schema.communityCheckoutAttempts)
      .where(eq(schema.communityCheckoutAttempts.publicId, checkoutId));
    expect(attempt!.status).toBe("refunded");

    // The provider's own refund event, arriving later, changes nothing.
    expect(
      await webhook(setup, "evt-refunded", "payment.refunded", {
        payment_id: "pi_first",
        metadata: { courselit_community_checkout_id: checkoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("rejected");
    expect(setup.provider.refunds).toHaveLength(1);
    await setup.runtime.close();
  });

  it("keeps the request waiting when the provider cannot refund", async () => {
    const setup = await setUp();
    await payToJoin(setup);
    const membership = await communityMembership(setup);
    setup.provider.failRefunds = true;

    const rejected = await decide(setup, membership.publicId, {
      status: "rejected",
      rejectionReason: "Not a fit",
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body).toMatchObject({ details: { reason: "refund_failed" } });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(setup.provider.cancelledSubscriptions).toHaveLength(0);
    expect(await rejectionNotices(setup)).toHaveLength(0);

    // Once the provider recovers the rejection goes through, refunding once.
    setup.provider.failRefunds = false;
    expect(
      await decide(setup, membership.publicId, {
        status: "rejected",
        rejectionReason: "Not a fit",
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(1);
    expect(await rejectionNotices(setup)).toHaveLength(1);
    await setup.runtime.close();
  });

  it("refunds nothing when staff remove an approved paid member", async () => {
    const setup = await setUp();
    await payToJoin(setup);
    const membership = await communityMembership(setup);
    await decide(setup, membership.publicId, { status: "active" });
    expect(
      await decide(setup, membership.publicId, {
        status: "rejected",
        rejectionReason: "Removed",
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(0);
    expect(setup.provider.cancelledSubscriptions).toEqual([SUBSCRIPTION_ID]);
    // Only a declined request is announced; approving and removing are not.
    expect(await rejectionNotices(setup)).toHaveLength(0);
    expect((await learnerNotifications(setup)).map((row) => row.type)).toEqual([
      "community_membership_granted",
    ]);
    await setup.runtime.close();
  });
});

function membersWaiting(setup: Setup) {
  return dispatch(setup.runtime, {
    method: "GET",
    path: `/v1/communities/${setup.communityId}/members?status=pending`,
    headers: setup.adminHeaders,
  });
}

function withdraw(setup: Setup) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/leave`,
    headers: setup.learnerHeaders,
    body: {},
  });
}

async function viewerMembership(setup: Setup) {
  const response = await dispatch(setup.runtime, {
    method: "GET",
    path: `/v1/learner/communities/${setup.communityId}`,
    headers: setup.learnerHeaders,
  });
  return (response.body as { membership: Record<string, unknown> | null }).membership;
}

async function paymentRow(setup: Setup, providerPaymentId: string) {
  const [payment] = await setup.runtime.db
    .select()
    .from(schema.communityPayments)
    .where(eq(schema.communityPayments.providerPaymentId, providerPaymentId));
  return payment;
}

async function subscriptionRow(setup: Setup) {
  const [subscription] = await setup.runtime.db
    .select()
    .from(schema.communitySubscriptions)
    .where(eq(schema.communitySubscriptions.providerSubscriptionId, SUBSCRIPTION_ID));
  return subscription;
}

/** A free plan next to the paid one, and the learner asking to join on it. */
async function askToJoinFree(setup: Setup) {
  const plan = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/communities/${setup.communityId}/plans`,
    headers: setup.adminHeaders,
    body: { name: "Free access", kind: "free", type: "free" },
  });
  expect(plan.status).toBe(201);
  const checkout = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/checkout`,
    headers: { ...setup.learnerHeaders, "idempotency-key": "free-join" },
    body: { planId: (plan.body as { id: string }).id, joiningReason: "Curious" },
  });
  expect(checkout.status).toBe(201);
}

describe.serial("payments for someone staff turned away or suspended", () => {
  it("refunds a late payment instead of letting them in where members join freely", async () => {
    const setup = await setUp();
    const checkoutId = ((await startCheckout(setup, "Hello")).body as { id: string }).id;
    const { publicId } = await communityMembership(setup);
    await dispatch(setup.runtime, {
      method: "PATCH",
      path: `/v1/communities/${setup.communityId}`,
      headers: setup.adminHeaders,
      body: { autoAcceptMembers: true },
    });
    await decide(setup, publicId, { status: "rejected", rejectionReason: "Not a fit" });

    expect(
      await webhook(setup, "evt-late", "payment.succeeded", paid(checkoutId, "pi_late")),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("rejected");
    expect(await learnerSpaces(setup)).toBe(0);
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({ providerPaymentId: "pi_late" }),
    ]);
    await setup.runtime.close();
  });

  it("stays rejected when a payment of the open checkout fails", async () => {
    const setup = await setUp();
    const checkoutId = ((await startCheckout(setup, "Hello")).body as { id: string }).id;
    const { publicId } = await communityMembership(setup);
    await decide(setup, publicId, { status: "rejected", rejectionReason: "Not a fit" });
    expect(
      await webhook(setup, "evt-failed", "payment.failed", paid(checkoutId, "pi_failed")),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("rejected");
    await setup.runtime.close();
  });

  it("cancels a past-due subscription when staff remove the member", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);
    const { publicId } = await communityMembership(setup);
    await decide(setup, publicId, { status: "active" });
    const pastDue = {
      subscription_id: SUBSCRIPTION_ID,
      status: "past_due",
      metadata: { courselit_community_checkout_id: checkoutId },
    };
    expect(
      await webhook(setup, "evt-past-due", "subscription.past_due", pastDue),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("payment_failed");

    // Saving nothing new about them leaves the billing alone.
    await decide(setup, publicId, { role: "member" });
    expect(setup.provider.cancelledSubscriptions).toEqual([]);

    expect(
      await decide(setup, publicId, { status: "rejected", rejectionReason: "Removed" }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.cancelledSubscriptions).toEqual([SUBSCRIPTION_ID]);

    // The provider's own notice of the cancellation doesn't lift the rejection.
    await webhook(setup, "evt-cancelled", "subscription.cancelled", {
      ...pastDue,
      status: "cancelled",
    });
    expect((await communityMembership(setup)).status).toBe("rejected");
    await setup.runtime.close();
  });

  it("returns a suspended request to waiting after a failed renewal", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);
    const { id } = await communityMembership(setup);
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({
        status: "banned",
        statusBeforeBan: "pending",
        bannedUntil: new Date("2026-03-12T00:00:00.000Z"),
      })
      .where(eq(schema.learnerMemberships.id, id));
    expect(
      await webhook(setup, "evt-past-due", "subscription.past_due", {
        subscription_id: SUBSCRIPTION_ID,
        status: "past_due",
        metadata: { courselit_community_checkout_id: checkoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect(await communityMembership(setup)).toMatchObject({
      status: "banned",
      statusBeforeBan: "pending",
    });
    await setup.runtime.close();
  });
});

describe.serial("paid join requests: unpaid, late, failed and withdrawn", () => {
  for (const duration of ["forever", "once"] as const) {
    it(`approves a request whose 100% code covers ${duration === "forever" ? "every payment" : "the first payment"}`, async () => {
      const setup = await setUp();
      const sessions = `/v1/public/${setup.world.schoolA.publicId}/checkout-sessions`;
      const created = await dispatch(setup.runtime, {
        method: "POST",
        path: "/v1/coupons",
        headers: setup.adminHeaders,
        body: { code: "FREEALL", discountType: "percent", percentOff: 100, duration },
      });
      expect(created.status).toBe(201);
      const session = await dispatch(setup.runtime, {
        method: "POST",
        path: sessions,
        headers: setup.learnerHeaders,
        body: { communityId: setup.communityId, planId: setup.planId },
      });
      const sessionId = (session.body as { id: string }).id;
      await dispatch(setup.runtime, {
        method: "POST",
        path: `${sessions}/${sessionId}/coupon`,
        headers: setup.learnerHeaders,
        body: { code: "FREEALL" },
      });
      const checkout = await dispatch(setup.runtime, {
        method: "POST",
        path: `/v1/learner/checkout-sessions/${sessionId}/checkout`,
        headers: setup.learnerHeaders,
        body: { returnUrl: "http://localhost:3000/checkout", joiningReason: "Please" },
      });
      expect(checkout.status).toBe(201);
      const { publicId } = await communityMembership(setup);
      if (duration === "once") {
        // Later payments cost money, so the provider still has to confirm.
        expect(
          (await decide(setup, publicId, { status: "active" })).body,
        ).toMatchObject({ details: { reason: "payment_not_received" } });
        const checkoutId = (checkout.body as { id: string }).id;
        expect(
          await webhook(setup, "evt-zero", "payment.succeeded", {
            ...paid(checkoutId, "pi_zero"),
            amount: 0,
          }),
        ).toMatchObject({ status: 200 });
      }

      // Nothing was paid, so rejecting has nothing to refund.
      const nothingLeftToPay = { paymentReceived: false, awaitingPayment: false };
      expect(((await membersWaiting(setup)).body as { items: unknown[] }).items).toEqual([
        expect.objectContaining({ id: publicId, ...nothingLeftToPay }),
      ]);
      const seenByLearner = await dispatch(setup.runtime, {
        method: "GET",
        path: `/v1/learner/communities/${setup.communityId}`,
        headers: setup.learnerHeaders,
      });
      expect(seenByLearner.body).toMatchObject({
        membership: { status: "pending", ...nothingLeftToPay },
      });

      // Opening a checkout they don't finish leaves the request approvable.
      await startCheckout(setup, "Changed my mind");
      expect(await decide(setup, publicId, { status: "active" })).toMatchObject({ status: 200 });
      expect(await learnerSpaces(setup)).toBeGreaterThan(0);
      await setup.runtime.close();
    });
  }

  it("won't approve a paid-plan request whose payment never arrived", async () => {
    const setup = await setUp();
    const checkout = await startCheckout(setup, "Abandoned at the payment page");
    expect(checkout.status).toBe(201);
    const membership = await communityMembership(setup);
    expect(membership.status).toBe("pending");

    const waiting = await membersWaiting(setup);
    expect((waiting.body as { items: unknown[] }).items).toEqual([
      expect.objectContaining({
        id: membership.publicId,
        paymentReceived: false,
        awaitingPayment: true,
      }),
    ]);

    const approved = await decide(setup, membership.publicId, { status: "active" });
    expect(approved.status).toBe(409);
    expect(approved.body).toMatchObject({ details: { reason: "payment_not_received" } });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(await learnerSpaces(setup)).toBe(0);

    // Paying later turns it into an ordinary paid request staff can approve.
    const checkoutId = (checkout.body as { id: string }).id;
    expect(
      await webhook(setup, "evt-late-pay", "payment.succeeded", paid(checkoutId, "pi_late")),
    ).toMatchObject({ status: 200 });
    expect((await membersWaiting(setup)).body).toMatchObject({
      items: [expect.objectContaining({ paymentReceived: true, awaitingPayment: false })],
    });
    expect(await decide(setup, membership.publicId, { status: "active" })).toMatchObject({
      status: 200,
    });
    expect((await communityMembership(setup)).status).toBe("active");
    await setup.runtime.close();
  });

  it("keeps a paid request on its plan until another plan is paid for too", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);
    const better = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${setup.communityId}/plans`,
      headers: setup.adminHeaders,
      body: {
        name: "Everything",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 90,
        amountMinor: 9000,
      },
    });
    expect(better.status).toBe(201);
    const betterPlanId = (better.body as { id: string }).id;
    const started = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${setup.communityId}/checkout`,
      headers: { ...setup.learnerHeaders, "idempotency-key": "better-plan" },
      body: { planId: betterPlanId, joiningReason: "More, please" },
    });
    expect(started.status).toBe(201);
    // Not paid yet: the request is still the one the learner paid for.
    expect(await communityMembership(setup)).toMatchObject({
      status: "pending",
      paymentPlanId: setup.planId,
      sessionId: checkoutId,
    });
    expect((await membersWaiting(setup)).body).toMatchObject({
      items: [
        expect.objectContaining({ paymentReceived: true, awaitingPayment: false }),
      ],
    });

    // A request on a plan nobody paid for waits, whatever else was paid.
    const membership = await communityMembership(setup);
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ paymentPlanId: betterPlanId })
      .where(eq(schema.learnerMemberships.id, membership.id));
    expect((await membersWaiting(setup)).body).toMatchObject({
      items: [
        expect.objectContaining({ paymentReceived: false, awaitingPayment: true }),
      ],
    });
    expect(
      await decide(setup, membership.publicId, { status: "active" }),
    ).toMatchObject({
      status: 409,
      body: { details: { reason: "payment_not_received" } },
    });

    const betterCheckoutId = (started.body as { id: string }).id;
    expect(
      await webhook(setup, "evt-better", "payment.succeeded", {
        payment_id: "pi_better",
        amount: 9000,
        currency: "USD",
        metadata: { courselit_community_checkout_id: betterCheckoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect(
      await decide(setup, membership.publicId, { status: "active" }),
    ).toMatchObject({
      status: 200,
    });
    expect(await communityMembership(setup)).toMatchObject({
      status: "active",
      paymentPlanId: betterPlanId,
    });
    await setup.runtime.close();
  });

  it("still approves free-plan requests", async () => {
    const setup = await setUp();
    await askToJoinFree(setup);
    const membership = await communityMembership(setup);
    expect(membership.status).toBe("pending");
    expect((await membersWaiting(setup)).body).toMatchObject({
      items: [expect.objectContaining({ paymentReceived: false, awaitingPayment: false })],
    });
    expect(await decide(setup, membership.publicId, { status: "active" })).toMatchObject({
      status: 200,
    });
    expect((await communityMembership(setup)).status).toBe("active");
    expect(await rejectionNotices(setup)).toHaveLength(0);
    await setup.runtime.close();
  });

  it("tells the learner a free request was declined, without refund wording", async () => {
    const setup = await setUp();
    await askToJoinFree(setup);
    const membership = await communityMembership(setup);
    expect(
      await decide(setup, membership.publicId, {
        status: "rejected",
        rejectionReason: "Invite only",
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(0);
    const name = await communityName(setup);
    expect(await rejectionNotices(setup)).toEqual([
      {
        type: "community_membership_rejected",
        title: "Community membership request declined",
        body: `Your request to join ${name} was declined. Reason: Invite only.`,
        href: "/dashboard",
      },
    ]);
    // Editing the reason of an already rejected request says nothing new.
    expect(
      await decide(setup, membership.publicId, { rejectionReason: "Invite only, sorry" }),
    ).toMatchObject({ status: 200 });
    expect(await rejectionNotices(setup)).toHaveLength(1);
    await setup.runtime.close();
  });

  it("refunds a payment that arrives after the request was rejected", async () => {
    const setup = await setUp();
    const checkout = await startCheckout(setup, "Paying slowly");
    const checkoutId = (checkout.body as { id: string }).id;
    const membership = await communityMembership(setup);
    expect(
      await decide(setup, membership.publicId, {
        status: "rejected",
        rejectionReason: "Not a fit",
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(0);

    // The subscription starts first: it is stopped straight away.
    expect(
      await webhook(setup, "evt-late-sub", "subscription.active", {
        subscription_id: SUBSCRIPTION_ID,
        metadata: { courselit_community_checkout_id: checkoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.cancelledSubscriptions).toEqual([SUBSCRIPTION_ID]);
    expect((await subscriptionRow(setup))!.status).toBe("cancelled");

    // Then the money arrives, and goes straight back.
    expect(
      await webhook(setup, "evt-late-paid", "payment.succeeded", paid(checkoutId, "pi_late")),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({ providerPaymentId: "pi_late", amountMinor: 1000 }),
    ]);
    expect(await paymentRow(setup, "pi_late")).toMatchObject({
      status: "refunded",
      refundedAmountMinor: 1000,
    });
    expect((await communityMembership(setup)).status).toBe("rejected");
    expect(await learnerSpaces(setup)).toBe(0);
    // No sale or join request is announced, and no receipt is sent.
    const notifications = await staffNotifications(setup);
    expect(notifications.some((row) => row.title.startsWith("New paid"))).toBe(false);
    const receipts = (await emailsTo(setup, setup.email)).filter((payload) =>
      payload.idempotencyKey?.startsWith("receipt:"),
    );
    expect(receipts).toHaveLength(0);
    await setup.runtime.close();
  });

  it("retries the refund of a late payment until the provider takes it", async () => {
    const setup = await setUp();
    const checkout = await startCheckout(setup, "Paying slowly");
    const checkoutId = (checkout.body as { id: string }).id;
    const membership = await communityMembership(setup);
    await decide(setup, membership.publicId, { status: "rejected", rejectionReason: "No" });
    setup.provider.failRefunds = true;
    const failed = await webhook(
      setup,
      "evt-late-paid",
      "payment.succeeded",
      paid(checkoutId, "pi_late"),
    );
    expect(failed.status).not.toBe(200);
    expect((await communityMembership(setup)).status).toBe("rejected");

    // The provider redelivers the event once it is back.
    setup.provider.failRefunds = false;
    expect(
      await webhook(setup, "evt-late-paid", "payment.succeeded", paid(checkoutId, "pi_late")),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(1);
    expect((await paymentRow(setup, "pi_late"))!.status).toBe("refunded");
    expect((await communityMembership(setup)).status).toBe("rejected");
    await setup.runtime.close();
  });

  it("keeps a request waiting through a failed renewal and its recovery", async () => {
    const setup = await setUp();
    const checkoutId = await payToJoin(setup);
    const subscription = {
      subscription_id: SUBSCRIPTION_ID,
      metadata: { courselit_community_checkout_id: checkoutId },
    };
    expect(
      await webhook(setup, "evt-past-due", "subscription.past_due", subscription),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(
      await webhook(setup, "evt-recovered", "subscription.active", subscription),
    ).toMatchObject({ status: 200 });
    expect(
      await webhook(setup, "evt-renewed", "payment.succeeded", paid(checkoutId, "pi_renewed")),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(await learnerSpaces(setup)).toBe(0);
    await setup.runtime.close();
  });

  it("keeps an unpaid request waiting when its first payment fails", async () => {
    const setup = await setUp();
    const checkout = await startCheckout(setup, "Card declined");
    const checkoutId = (checkout.body as { id: string }).id;
    expect(
      await webhook(setup, "evt-declined", "payment.failed", {
        payment_id: "pi_declined",
        metadata: { courselit_community_checkout_id: checkoutId },
      }),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    // Paying on a second go is still just a request.
    const retry = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${setup.communityId}/checkout`,
      headers: { ...setup.learnerHeaders, "idempotency-key": "second-go" },
      body: { planId: setup.planId, joiningReason: "Card declined" },
    });
    expect(retry.status).toBe(201);
    expect(
      await webhook(
        setup,
        "evt-second-go",
        "payment.succeeded",
        paid((retry.body as { id: string }).id, "pi_second_go"),
      ),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    await setup.runtime.close();
  });

  it("lets a learner withdraw a free request", async () => {
    const setup = await setUp();
    await askToJoinFree(setup);
    expect(await viewerMembership(setup)).toMatchObject({
      status: "pending",
      paymentReceived: false,
    });
    expect(await withdraw(setup)).toMatchObject({
      status: 200,
      body: { left: true, accessEndsAt: null },
    });
    expect((await communityMembership(setup)).status).toBe("expired");
    expect((await membersWaiting(setup)).body).toMatchObject({ items: [] });
    expect(setup.provider.refunds).toHaveLength(0);
    expect(setup.provider.cancelledSubscriptions).toHaveLength(0);
    await setup.runtime.close();
  });

  it("refunds and cancels a paid request the learner withdraws", async () => {
    const setup = await setUp();
    await payToJoin(setup);
    expect(await viewerMembership(setup)).toMatchObject({
      status: "pending",
      paymentReceived: true,
    });

    setup.provider.failRefunds = true;
    const refused = await withdraw(setup);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "refund_failed" } });
    expect((await communityMembership(setup)).status).toBe("pending");
    expect(setup.provider.cancelledSubscriptions).toHaveLength(0);

    setup.provider.failRefunds = false;
    expect(await withdraw(setup)).toMatchObject({ status: 200, body: { left: true } });
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({ providerPaymentId: "pi_first", amountMinor: 1000 }),
    ]);
    expect(setup.provider.cancellations).toEqual([
      { id: SUBSCRIPTION_ID, atPeriodEnd: false },
    ]);
    expect((await subscriptionRow(setup))!.status).toBe("cancelled");
    expect(await paymentRow(setup, "pi_first")).toMatchObject({ status: "refunded" });
    expect((await communityMembership(setup)).status).toBe("expired");
    expect(await learnerSpaces(setup)).toBe(0);
    await setup.runtime.close();
  });

  it("keeps what an earlier membership paid when a new request is withdrawn", async () => {
    const setup = await setUp();
    await payToJoin(setup);
    const joined = await communityMembership(setup);
    expect(await decide(setup, joined.publicId, { status: "active" })).toMatchObject({
      status: 200,
    });
    // The membership has run its course.
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(eq(schema.learnerMemberships.id, joined.id));
    await setup.runtime.db
      .update(schema.communitySubscriptions)
      .set({ status: "expired" });

    setup.runtime.clock = freezeRuntimeClock(new Date("2026-03-11T00:00:00.000Z"));
    const again = await startCheckout(setup, "Back for more");
    expect(again.status).toBe(201);
    expect((await communityMembership(setup)).status).toBe("pending");
    // The new request hasn't been paid for, so staff can't approve it yet.
    expect(await decide(setup, joined.publicId, { status: "active" })).toMatchObject({
      status: 409,
      body: { details: { reason: "payment_not_received" } },
    });
    expect(await withdraw(setup)).toMatchObject({ status: 200, body: { left: true } });
    expect(setup.provider.refunds).toHaveLength(0);
    expect(await paymentRow(setup, "pi_first")).toMatchObject({ status: "succeeded" });

    // Paying for the new request makes that payment, and only it, refundable.
    const third = await startCheckout(setup, "Third time");
    expect(
      await webhook(setup, "evt-second-payment", "payment.succeeded", {
        ...paid((third.body as { id: string }).id, "pi_second"),
        subscription_id: "sub_second_request",
      }),
    ).toMatchObject({ status: 200 });
    expect(await withdraw(setup)).toMatchObject({ status: 200, body: { left: true } });
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({ providerPaymentId: "pi_second", amountMinor: 1000 }),
    ]);
    await setup.runtime.close();
  });

  it("refunds a payment that arrives after its request was withdrawn, and one made before another checkout", async () => {
    const setup = await setUp();
    const checkout = await startCheckout(setup, "In a hurry");
    expect(await withdraw(setup)).toMatchObject({ status: 200 });
    expect(
      await webhook(
        setup,
        "evt-late",
        "payment.succeeded",
        paid((checkout.body as { id: string }).id, "pi_late"),
      ),
    ).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("pending");
    // Another checkout started meanwhile is part of the same request.
    expect((await startCheckout(setup, "Trying again")).status).toBe(201);
    expect(await withdraw(setup)).toMatchObject({ status: 200, body: { left: true } });
    expect(setup.provider.refunds).toEqual([
      expect.objectContaining({ providerPaymentId: "pi_late" }),
    ]);
    await setup.runtime.close();
  });

  it("withdraws an unpaid paid-plan request without calling the provider", async () => {
    const setup = await setUp();
    await startCheckout(setup, "Changed my mind");
    expect(await withdraw(setup)).toMatchObject({ status: 200 });
    expect((await communityMembership(setup)).status).toBe("expired");
    expect(setup.provider.refunds).toHaveLength(0);
    expect(setup.provider.cancelledSubscriptions).toHaveLength(0);
    await setup.runtime.close();
  });
});

describe("installmentPayment", () => {
  const plan = { kind: "installment", installmentCount: 3 };

  it("numbers the payments of an installment plan", () => {
    expect(installmentPayment(plan, 1)).toEqual({ number: 1, count: 3 });
    expect(installmentPayment(plan, 3)).toEqual({ number: 3, count: 3 });
  });

  it("says nothing for other plans or a count that doesn't fit", () => {
    expect(installmentPayment({ kind: "subscription", installmentCount: null }, 2)).toBeNull();
    expect(installmentPayment({ kind: "installment", installmentCount: null }, 1)).toBeNull();
    expect(installmentPayment(plan, 0)).toBeNull();
    expect(installmentPayment(plan, 4)).toBeNull();
  });

  it("shows in the staff alert's amount only for installments", () => {
    const sale = { amountMinor: 700, currency: "USD" };
    expect(alertAmount({ ...sale, installment: { number: 1, count: 3 } })).toBe(
      "$7.00 (payment 1 of 3)",
    );
    expect(alertAmount({ ...sale, installment: null })).toBe("$7.00");
  });
});
