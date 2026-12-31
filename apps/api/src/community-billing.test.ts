import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  COMMUNITY_MEMBER_LEFT_NOTIFICATION_TYPE,
  memberLeftAlertText,
} from "./community-leave-notifications.js";
import type { CancelSubscriptionOptions, CancelSubscriptionResult } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

/** A provider whose cancellation can be made to fail, like a provider outage. */
class FlakyPaymentProvider extends MemoryPaymentProvider {
  failCancellation = false;
  cancelAttempts = 0;

  override async cancelSubscription(
    providerSubscriptionId: string,
    options: CancelSubscriptionOptions = {},
  ): Promise<CancelSubscriptionResult> {
    this.cancelAttempts += 1;
    if (this.failCancellation) throw new Error("provider_down");
    return super.cancelSubscription(providerSubscriptionId, options);
  }
}

type PlanKind = "free" | "subscription" | "installment";

type Setup = {
  runtime: Runtime;
  world: SeededWorld;
  provider: FlakyPaymentProvider;
  adminHeaders: Record<string, string>;
  learnerHeaders: Record<string, string>;
  communityId: string;
  communityInternalId: string;
  learnerAccountId: string;
  membershipId: string;
  providerSubscriptionId: string | null;
  postId: string;
  spaceId: string;
};

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function planBody(kind: PlanKind) {
  if (kind === "free") return { name: "Free access", kind: "free", type: "free" };
  if (kind === "installment") {
    return {
      name: "Three payments",
      kind: "installment",
      amountMinor: 3000,
      billingInterval: "month",
      installmentCount: 3,
      providerProductId: "community-installments",
    };
  }
  return {
    name: "Monthly access",
    kind: "subscription",
    type: "subscription",
    subscriptionMonthlyAmount: 10,
    amountMinor: 1000,
    billingInterval: "month",
    providerProductId: "community-monthly",
  };
}

/** Puts a learner into the seeded school community on a plan of `kind`. */
async function setupMember(kind: PlanKind): Promise<Setup> {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  const provider = new FlakyPaymentProvider();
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

  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${communityId}/plans`,
    headers: adminHeaders,
    body: planBody(kind),
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;

  const email = `${kind}-member@example.com`;
  const signUp = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: "Community Member",
    },
  });
  const learnerHeaders = {
    cookie: learnerCookie(signUp),
    "x-school-id": world.schoolA.publicId,
  };
  const checkout = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/communities/${communityId}/checkout`,
    headers: { ...learnerHeaders, "idempotency-key": `${kind}-community-checkout` },
    body: { planId },
  });
  expect(checkout.status).toBe(201);

  let providerSubscriptionId: string | null = null;
  if (kind !== "free") {
    providerSubscriptionId = `${kind}-provider-subscription`;
    const event = {
      type: "payment.succeeded",
      data: {
        payment_id: `${kind}-community-payment`,
        subscription_id: providerSubscriptionId,
        amount: kind === "installment" ? 3000 : 1000,
        currency: "USD",
        metadata: {
          courselit_community_checkout_id: (checkout.body as { id: string }).id,
        },
      },
    };
    expect(
      await dispatch(runtime, {
        method: "POST",
        path: "/v1/storefront/webhooks/stripe",
        headers: { "stripe-event-id": `${kind}-community-paid` },
        rawBody: JSON.stringify(event),
      }),
    ).toMatchObject({ status: 200 });
  }

  const [account] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.email, email),
      ),
    );
  const membership = await communityMembership(runtime, account!.id);
  expect(membership?.status).toBe("active");

  // The community membership unlocks the school's spaces; post in one so the
  // test can check the learner loses access to it later.
  const spaces = await dispatch(runtime, {
    method: "GET",
    path: "/v1/learner/spaces",
    headers: learnerHeaders,
  });
  const spaceId = (spaces.body as { items: Array<{ id: string }> }).items[0]!.id;
  const post = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/spaces/${spaceId}/posts`,
    headers: learnerHeaders,
    body: { title: "Hello members", content: "First post" },
  });
  expect(post.status).toBe(201);

  return {
    runtime,
    world,
    provider,
    adminHeaders,
    learnerHeaders,
    communityId,
    communityInternalId: community!.id,
    learnerAccountId: account!.id,
    membershipId: membership!.publicId,
    providerSubscriptionId,
    postId: (post.body as { id: string }).id,
    spaceId,
  };
}

async function communityMembership(runtime: Runtime, schoolAccountId: string) {
  const [row] = await runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    );
  return row;
}

async function subscriptionRows(runtime: Runtime) {
  return runtime.db.select().from(schema.communitySubscriptions);
}

function removeMember(setup: Setup, headers: Record<string, string>) {
  return dispatch(setup.runtime, {
    method: "PATCH",
    path: `/v1/community-memberships/${setup.membershipId}`,
    headers,
    body: { status: "rejected", rejectionReason: "Removed by staff" },
  });
}

async function learnerCanReadCommunity(setup: Setup) {
  const spaces = await dispatch(setup.runtime, {
    method: "GET",
    path: "/v1/learner/spaces",
    headers: setup.learnerHeaders,
  });
  const post = await dispatch(setup.runtime, {
    method: "GET",
    path: `/v1/learner/spaces/${setup.spaceId}/posts/${setup.postId}`,
    headers: setup.learnerHeaders,
  });
  return {
    spaces: (spaces.body as { items?: unknown[] }).items?.length ?? 0,
    postStatus: post.status,
  };
}

describe.serial("community billing when access ends", () => {
  for (const kind of ["subscription", "installment"] as const) {
    it(`cancels a ${kind} at the provider when staff remove the member`, async () => {
      const setup = await setupMember(kind);
      try {
        expect(await subscriptionRows(setup.runtime)).toMatchObject([
          { providerSubscriptionId: setup.providerSubscriptionId, status: "active" },
        ]);
        const before = await learnerCanReadCommunity(setup);
        expect(before.postStatus).toBe(200);
        expect(before.spaces).toBeGreaterThan(0);

        const removed = await removeMember(setup, setup.adminHeaders);
        expect(removed).toMatchObject({ status: 200, body: { status: "rejected" } });

        expect(setup.provider.cancelledSubscriptions).toEqual([
          setup.providerSubscriptionId!,
        ]);
        expect(await subscriptionRows(setup.runtime)).toMatchObject([
          { status: "cancelled", cancelAt: expect.any(Date) },
        ]);
        expect(
          (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
        ).toBe("rejected");
        const audit = await setup.runtime.db
          .select()
          .from(schema.auditEvents)
          .where(eq(schema.auditEvents.action, "community.subscription_cancelled"));
        expect(audit).toHaveLength(1);

        const after = await learnerCanReadCommunity(setup);
        expect(after.postStatus).not.toBe(200);
        expect(after.spaces).toBe(0);
        const listed = await dispatch(setup.runtime, {
          method: "GET",
          path: "/v1/learner/communities",
          headers: setup.learnerHeaders,
        });
        expect(listed).toMatchObject({ status: 200, body: { items: [] } });
      } finally {
        await setup.runtime.close();
      }
    }, 60_000);
  }

  it("does not call the provider when a free member is removed", async () => {
    const setup = await setupMember("free");
    try {
      const removed = await removeMember(setup, setup.adminHeaders);
      expect(removed.status).toBe(200);
      expect(setup.provider.cancelAttempts).toBe(0);
      expect(await subscriptionRows(setup.runtime)).toEqual([]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("rejected");
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("does not list a turned-off community to its members", async () => {
    const setup = await setupMember("free");
    try {
      const list = () =>
        dispatch(setup.runtime, {
          method: "GET",
          path: "/v1/learner/communities",
          headers: setup.learnerHeaders,
        });
      expect((await list()).body).toMatchObject({ items: [{ canLeave: true }] });
      // A team member stays in the community, so the storefront offers no way out.
      await setup.runtime.db.insert(schema.memberships).values({
        id: "66666666-6666-4666-8666-666666666662",
        publicId: "mem_billing_team",
        schoolId: (
          await setup.runtime.db
            .select({ schoolId: schema.schoolAccounts.schoolId })
            .from(schema.schoolAccounts)
            .where(eq(schema.schoolAccounts.id, setup.learnerAccountId))
        )[0]!.schoolId,
        schoolAccountId: setup.learnerAccountId,
        isOwner: false,
        permissions: ["products:read"],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      expect((await list()).body).toMatchObject({ items: [{ canLeave: false }] });
      await setup.runtime.db.update(schema.communities).set({ enabled: false });
      expect(await list()).toMatchObject({ status: 200, body: { items: [] } });
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("keeps the member and their billing untouched when the provider cannot cancel", async () => {
    const setup = await setupMember("subscription");
    try {
      setup.provider.failCancellation = true;
      const removed = await removeMember(setup, setup.adminHeaders);
      expect(removed).toMatchObject({
        status: 409,
        body: { code: "conflict" },
      });
      expect(setup.provider.cancelAttempts).toBe(1);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "active", cancelAt: null },
      ]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("active");
      expect((await learnerCanReadCommunity(setup)).postStatus).toBe(200);

      // Once the provider recovers, the same removal goes through.
      setup.provider.failCancellation = false;
      expect((await removeMember(setup, setup.adminHeaders)).status).toBe(200);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "cancelled" },
      ]);
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("does not let staff without the moderation permission remove a member", async () => {
    const setup = await setupMember("subscription");
    try {
      const key = await dispatch(setup.runtime, {
        method: "POST",
        path: "/v1/api-keys",
        headers: setup.adminHeaders,
        body: { name: "Community writer", permissions: ["communities:write"] },
      });
      expect(key.status).toBe(201);
      const removed = await removeMember(setup, {
        "x-api-key": (key.body as { key: string }).key,
      });
      expect(removed.status).toBe(403);
      expect(setup.provider.cancelAttempts).toBe(0);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "active" },
      ]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("active");
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("lists the learner's paid community and cancels billing when they leave", async () => {
    const setup = await setupMember("installment");
    try {
      const listed = await dispatch(setup.runtime, {
        method: "GET",
        path: "/v1/learner/communities",
        headers: setup.learnerHeaders,
      });
      expect(listed).toMatchObject({
        status: 200,
        body: {
          items: [
            {
              id: setup.communityId,
              membership: { status: "active" },
              billing: { kind: "installment", planName: "Three payments" },
            },
          ],
          nextCursor: null,
        },
      });

      const leave = () =>
        dispatch(setup.runtime, {
          method: "POST",
          path: `/v1/learner/communities/${setup.communityId}/leave`,
          headers: setup.learnerHeaders,
          body: {},
        });
      expect(await leave()).toMatchObject({ status: 200, body: { left: true } });
      expect(setup.provider.cancelledSubscriptions).toEqual([
        setup.providerSubscriptionId!,
      ]);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "cancelled" },
      ]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("expired");
      expect((await learnerCanReadCommunity(setup)).postStatus).not.toBe(200);

      // Leaving again is a no-op: no second provider call.
      expect(await leave()).toMatchObject({ status: 200, body: { left: true } });
      expect(setup.provider.cancelAttempts).toBe(1);
      expect(
        await dispatch(setup.runtime, {
          method: "GET",
          path: "/v1/learner/communities",
          headers: setup.learnerHeaders,
        }),
      ).toMatchObject({ status: 200, body: { items: [] } });
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("keeps the learner in the community when the provider cannot cancel on leave", async () => {
    const setup = await setupMember("subscription");
    try {
      setup.provider.failCancellation = true;
      const left = await dispatch(setup.runtime, {
        method: "POST",
        path: `/v1/learner/communities/${setup.communityId}/leave`,
        headers: setup.learnerHeaders,
        body: {},
      });
      expect(left.status).toBe(409);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "active" },
      ]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("active");
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("cancels billing when staff delete the learner's contact", async () => {
    const setup = await setupMember("subscription");
    try {
      const [account] = await setup.runtime.db
        .select({ publicId: schema.schoolAccounts.publicId })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, setup.learnerAccountId));
      const deleted = await dispatch(setup.runtime, {
        method: "DELETE",
        path: `/v1/contacts/${account!.publicId}`,
        headers: setup.adminHeaders,
      });
      expect(deleted.status).toBe(200);
      expect(setup.provider.cancelledSubscriptions).toEqual([
        setup.providerSubscriptionId!,
      ]);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "cancelled" },
      ]);
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("cancels every member's billing when staff delete the community", async () => {
    const setup = await setupMember("subscription");
    try {
      setup.provider.failCancellation = true;
      const blocked = await dispatch(setup.runtime, {
        method: "DELETE",
        path: `/v1/communities/${setup.communityId}`,
        headers: setup.adminHeaders,
      });
      expect(blocked.status).toBe(409);
      const [stillThere] = await setup.runtime.db
        .select({ deletedAt: schema.communities.deletedAt })
        .from(schema.communities)
        .where(eq(schema.communities.id, setup.communityInternalId));
      expect(stillThere?.deletedAt).toBeNull();

      setup.provider.failCancellation = false;
      const deleted = await dispatch(setup.runtime, {
        method: "DELETE",
        path: `/v1/communities/${setup.communityId}`,
        headers: setup.adminHeaders,
      });
      expect(deleted.status).toBe(200);
      expect(setup.provider.cancelledSubscriptions).toEqual([
        setup.providerSubscriptionId!,
      ]);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "cancelled" },
      ]);
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);
});

async function emailsTo(setup: Setup, email: string) {
  const jobs = await setup.runtime.db.select().from(schema.integrationOutboxJobs);
  return jobs
    .map((job) => job.payload as SendSchoolEmailPayload)
    .filter((payload) => payload?.to === email);
}

async function memberLeftAlerts(setup: Setup) {
  return setup.runtime.db
    .select({ title: schema.notifications.title, body: schema.notifications.body })
    .from(schema.notifications)
    .where(eq(schema.notifications.type, COMMUNITY_MEMBER_LEFT_NOTIFICATION_TYPE));
}

function leave(setup: Setup) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/leave`,
    headers: setup.learnerHeaders,
    body: {},
  });
}

function listLearnerCommunities(setup: Setup) {
  return dispatch(setup.runtime, {
    method: "GET",
    path: "/v1/learner/communities",
    headers: setup.learnerHeaders,
  });
}

describe.serial("leaving a community", () => {
  const periodEnd = new Date("2026-04-10T00:00:00.000Z");

  it("keeps a subscriber's access until the paid period ends, then ends it", async () => {
    const setup = await setupMember("subscription");
    try {
      // Emails give dates in the school's time zone, where it ends on April 9.
      await setup.runtime.db
        .update(schema.schools)
        .set({ timeZone: "America/New_York" })
        .where(eq(schema.schools.id, setup.world.schoolA.id));
      setup.provider.periodEnd = periodEnd;
      expect(await leave(setup)).toMatchObject({
        status: 200,
        body: { left: false, accessEndsAt: periodEnd.toISOString() },
      });
      expect(setup.provider.cancellations).toEqual([
        { id: setup.providerSubscriptionId!, atPeriodEnd: true },
      ]);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "active", cancelAt: periodEnd },
      ]);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("active");
      expect(await learnerCanReadCommunity(setup)).toMatchObject({ postStatus: 200 });
      expect(await listLearnerCommunities(setup)).toMatchObject({
        status: 200,
        body: {
          items: [
            {
              id: setup.communityId,
              billing: {
                kind: "subscription",
                accessEndsAt: periodEnd.toISOString(),
              },
            },
          ],
        },
      });

      // The member hears from the school; the team gets a churn alert.
      const emails = await emailsTo(setup, "subscription-member@example.com");
      const confirmation = emails.find((email) =>
        email.idempotencyKey.startsWith("community-left:"),
      );
      expect(confirmation?.subject).toContain("subscription is cancelled");
      expect(confirmation?.text).toContain("April 9, 2026");
      expect(confirmation?.text).toContain("won't be charged again");
      const alerts = await memberLeftAlerts(setup);
      expect(alerts.length).toBeGreaterThan(0);
      expect(alerts[0]!.title).toStartWith("Member cancelled");
      expect(alerts[0]!.body).toContain("April 9, 2026");
      expect(alerts[0]!.body).toContain("Monthly access");
      const ownerEmails = await emailsTo(setup, setup.world.owner.email);
      expect(ownerEmails.some((email) => email.subject.includes("Member cancelled"))).toBe(
        true,
      );

      // Leaving again changes nothing and sends nothing more.
      expect(await leave(setup)).toMatchObject({
        status: 200,
        body: { left: false, accessEndsAt: periodEnd.toISOString() },
      });
      expect(setup.provider.cancelAttempts).toBe(1);
      expect(
        (await emailsTo(setup, "subscription-member@example.com")).filter((email) =>
          email.idempotencyKey.startsWith("community-left:"),
        ),
      ).toHaveLength(1);
      expect(await memberLeftAlerts(setup)).toHaveLength(alerts.length);

      // The provider ends the subscription when the period is over.
      expect(
        await dispatch(setup.runtime, {
          method: "POST",
          path: "/v1/storefront/webhooks/stripe",
          headers: { "stripe-event-id": "subscription-period-ended" },
          rawBody: JSON.stringify({
            type: "subscription.cancelled",
            data: { subscription_id: setup.providerSubscriptionId },
          }),
        }),
      ).toMatchObject({ status: 200 });
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("expired");
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "cancelled" },
      ]);
      expect((await learnerCanReadCommunity(setup)).postStatus).not.toBe(200);
      expect(await listLearnerCommunities(setup)).toMatchObject({
        status: 200,
        body: { items: [] },
      });
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("falls back to the last renewal's period end when the provider doesn't say", async () => {
    const setup = await setupMember("subscription");
    try {
      await setup.runtime.db
        .update(schema.communitySubscriptions)
        .set({ currentPeriodEnd: periodEnd });
      expect(await leave(setup)).toMatchObject({
        status: 200,
        body: { left: false, accessEndsAt: periodEnd.toISOString() },
      });
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("records nothing when the provider cannot stop the renewal", async () => {
    const setup = await setupMember("subscription");
    try {
      setup.provider.failCancellation = true;
      expect((await leave(setup)).status).toBe(409);
      expect(await subscriptionRows(setup.runtime)).toMatchObject([
        { status: "active", cancelAt: null },
      ]);
      expect(await memberLeftAlerts(setup)).toHaveLength(0);
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("ends a free membership at once and tells nobody", async () => {
    const setup = await setupMember("free");
    try {
      expect(await leave(setup)).toMatchObject({
        status: 200,
        body: { left: true, accessEndsAt: null },
      });
      expect(setup.provider.cancelAttempts).toBe(0);
      expect(
        (await communityMembership(setup.runtime, setup.learnerAccountId))?.status,
      ).toBe("expired");
      expect(
        (await emailsTo(setup, "free-member@example.com")).filter((email) =>
          email.idempotencyKey.startsWith("community-left:"),
        ),
      ).toHaveLength(0);
      expect(await memberLeftAlerts(setup)).toHaveLength(0);
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);

  it("ends an installment membership at once and confirms it", async () => {
    const setup = await setupMember("installment");
    try {
      expect(await leave(setup)).toMatchObject({
        status: 200,
        body: { left: true, accessEndsAt: null },
      });
      expect(setup.provider.cancellations).toEqual([
        { id: setup.providerSubscriptionId!, atPeriodEnd: false },
      ]);
      const confirmation = (
        await emailsTo(setup, "installment-member@example.com")
      ).find((email) => email.idempotencyKey.startsWith("community-left:"));
      expect(confirmation?.subject).toContain("You left");
      expect(confirmation?.text).toContain("remaining installments have been cancelled");
      const alerts = await memberLeftAlerts(setup);
      expect(alerts.length).toBeGreaterThan(0);
      expect(alerts[0]!.title).toStartWith("Member left");
      expect(alerts[0]!.body).toContain("remaining installments were cancelled");
    } finally {
      await setup.runtime.close();
    }
  }, 60_000);
});

describe("memberLeftAlertText", () => {
  it("says when a cancelled subscriber's access ends", () => {
    expect(
      memberLeftAlertText(
        {
          communityName: "Makers",
          planName: "Monthly",
          ending: "scheduled",
          accessEndsAt: new Date("2026-04-10T00:00:00.000Z"),
        },
        "Ada",
        "UTC",
      ),
    ).toEqual({
      title: "Member cancelled: Makers",
      body: "Ada cancelled their subscription to Makers (Monthly plan). They keep access until April 10, 2026, and won't be charged again.",
    });
  });

  it("dates the end of access in the school's time zone (#1373)", () => {
    const leave = {
      communityName: "Makers",
      planName: null,
      ending: "scheduled" as const,
      accessEndsAt: new Date("2026-04-10T00:00:00.000Z"),
    };
    expect(memberLeftAlertText(leave, "Ada", "America/New_York").body).toContain(
      "until April 9, 2026",
    );
  });

  it("falls back to the billing period when the end date is unknown", () => {
    expect(
      memberLeftAlertText(
        { communityName: "Makers", planName: null, ending: "scheduled", accessEndsAt: null },
        "Ada",
        "UTC",
      ).body,
    ).toBe(
      "Ada cancelled their subscription to Makers. They keep access until the end of their current billing period, and won't be charged again.",
    );
  });

  it("describes a paid member who left at once", () => {
    expect(
      memberLeftAlertText(
        { communityName: "Makers", planName: "Lifetime", ending: "ended", accessEndsAt: null },
        "Ada",
        "UTC",
      ),
    ).toEqual({ title: "Member left: Makers", body: "Ada left Makers (Lifetime plan)." });
  });
});
