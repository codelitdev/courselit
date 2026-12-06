import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { communityJoinStatus } from "./community-commerce.js";
import * as schema from "./db/schema/index.js";
import { stripeRefundTarget, type RefundPaymentInput } from "./payments.js";
import { saleAlertText } from "./purchase-notifications.js";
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

    // Once the provider recovers the rejection goes through, refunding once.
    setup.provider.failRefunds = false;
    expect(
      await decide(setup, membership.publicId, {
        status: "rejected",
        rejectionReason: "Not a fit",
      }),
    ).toMatchObject({ status: 200 });
    expect(setup.provider.refunds).toHaveLength(1);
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
    await setup.runtime.close();
  });
});
