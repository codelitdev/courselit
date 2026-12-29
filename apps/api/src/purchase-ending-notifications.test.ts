import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { purchaseSubscription } from "./learner-purchases.js";
import { refundAlertText, subscriptionCancelledAlertText } from "./purchase-ending-notifications.js";
import { dispatch } from "./test-learner-auth.js";
import {
  DAY,
  emailsTo,
  membershipStatus,
  ownerNotifications,
  recordConversion,
  setUpTrials,
  signUpLearner,
  startTrial,
  type TrialSetup,
} from "./test-trial-fixtures.js";

const EMAIL = "ada@example.com";

function deliver(
  setup: TrialSetup,
  eventId: string,
  type: string,
  data: Record<string, unknown>,
) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": eventId },
    rawBody: JSON.stringify({ type, data }),
  });
}

async function emails(setup: TrialSetup, prefix: string) {
  return (await emailsTo(setup.runtime, EMAIL)).filter((email) =>
    email.idempotencyKey.startsWith(prefix),
  );
}

async function purchases(setup: TrialSetup, headers: Record<string, string>) {
  const response = await dispatch(setup.runtime, {
    method: "GET",
    path: "/v1/learner/purchases",
    headers,
  });
  expect(response.status).toBe(200);
  return (response.body as { items: Array<Record<string, unknown>> }).items;
}

describe("alert texts", () => {
  const item = { title: "Exam prep", planName: "Monthly" };

  it("says what a refund took away, and nothing when access stays", () => {
    expect(refundAlertText({ ...item, endedItems: ["Exam prep", "Workbook"] }, "Ada", "$29.00")).toEqual({
      title: "Refund: Exam prep",
      body: "Ada's payment of $29.00 for Exam prep (Monthly) was refunded. They no longer have access to Exam prep and Workbook.",
    });
    expect(refundAlertText({ ...item, endedItems: [] }, "Ada", "$29.00").body).toBe(
      "Ada's payment of $29.00 for Exam prep (Monthly) was refunded.",
    );
  });

  it("tells a cancelled trial from a cancelled subscription", () => {
    expect(
      subscriptionCancelledAlertText({ ...item, trialing: true }, "Ada", "April 8, 2026"),
    ).toEqual({
      title: "Trial cancelled: Exam prep",
      body: "Ada cancelled their free trial of Exam prep (Monthly). They keep access until April 8, 2026, and won't be charged.",
    });
    expect(subscriptionCancelledAlertText({ ...item, trialing: false }, "Ada", null).body).toBe(
      "Ada cancelled their subscription to Exam prep (Monthly). They keep access until the end of their current billing period, and won't be charged again.",
    );
  });
});

describe.serial("full refunds", () => {
  for (const resourceType of ["product", "community"] as const) {
    it(`emails the learner and alerts the team once for a ${resourceType}`, async () => {
      const setup = await setUpTrials();
      const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
      const trial = await startTrial(setup, resourceType, learner.schoolAccountId);
      await recordConversion(setup, resourceType, trial, "pay_1");
      const title = resourceType === "product" ? "Exam prep" : setup.community.name;

      // Providers report one refund through several events.
      for (const id of ["evt_1", "evt_2"]) {
        const refunded = await deliver(setup, id, "payment.refunded", { payment_id: "pay_1" });
        expect(refunded.status).toBe(200);
      }

      expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("expired");
      const sent = await emails(setup, "refunded:");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toContain(`Your payment for ${title} was refunded`);
      expect(sent[0]!.text).toContain(`You no longer have access to ${title}.`);
      expect(sent[0]!.text).toContain(trial.attemptPublicId);
      const alerts = (await ownerNotifications(setup)).filter((row) =>
        row.title.startsWith("Refund:"),
      );
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.type).toBe("new_sale");
      expect(alerts[0]!.body).toContain("They no longer have access to");
      await setup.runtime.close();
    });
  }

  it("doesn't say access ended when a later purchase still gives it", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    await recordConversion(setup, "product", trial, "pay_1");
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ sessionId: "chk_later" })
      .where(eq(schema.learnerMemberships.id, trial.membershipId));

    await deliver(setup, "evt_1", "payment.refunded", { payment_id: "pay_1" });

    expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("active");
    const [sent] = await emails(setup, "refunded:");
    expect(sent!.text).toContain("has been refunded in full");
    expect(sent!.text).not.toContain("no longer have access");
    await setup.runtime.close();
  });

  it("says nothing about a partial refund or a dispute", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    await recordConversion(setup, "product", trial, "pay_1");
    await deliver(setup, "evt_1", "payment.partially_refunded", {
      payment_id: "pay_1",
      refunded_amount: 100,
    });
    await deliver(setup, "evt_2", "payment.disputed", { payment_id: "pay_1" });
    expect(await emails(setup, "refunded:")).toHaveLength(0);
    await setup.runtime.close();
  });
});

describe.serial("cancelling a product subscription", () => {
  const cancel = (setup: TrialSetup, headers: Record<string, string>) =>
    dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/products/${setup.product.publicId}/subscription/cancel`,
      headers,
    });

  it("confirms a cancelled trial by email, alerts the team, and shows it in Purchases", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    expect((await purchases(setup, learner.headers))[0]!.subscription).toEqual({
      status: "active",
      accessUntil: null,
    });

    expect((await cancel(setup, learner.headers)).status).toBe(200);
    expect((await cancel(setup, learner.headers)).status).toBe(200);

    const sent = await emails(setup, "subscription-cancelled:");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain("Your free trial of Exam prep is cancelled");
    expect(sent[0]!.text).toContain("You keep access to Exam prep until April 8, 2026.");
    const alerts = (await ownerNotifications(setup)).filter((row) =>
      row.title.includes("cancelled"),
    );
    expect(alerts.map((row) => row.title)).toEqual(["Trial cancelled: Exam prep"]);
    expect((await purchases(setup, learner.headers))[0]).toMatchObject({
      status: "trialing",
      subscription: { status: "cancelling", accessUntil: trial.trialEndsAt.toISOString() },
    });
    await setup.runtime.close();
  });

  it("confirms a cancelled paid subscription, on every one of its payments", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    await recordConversion(setup, "product", trial, "pay_1");
    expect((await cancel(setup, learner.headers)).status).toBe(200);
    const [sent] = await emails(setup, "subscription-cancelled:");
    expect(sent!.subject).toContain("Your Exam prep subscription is cancelled");
    expect(sent!.text).toContain("won't be charged again");
    expect((await purchases(setup, learner.headers))[0]).toMatchObject({
      status: "paid",
      subscription: { status: "cancelling" },
    });
    await setup.runtime.close();
  });

  it("emails the learner but not the team when staff cancel", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, EMAIL);
    await startTrial(setup, "product", learner.schoolAccountId);
    const [account] = await setup.runtime.db
      .select({ publicId: schema.schoolAccounts.publicId })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, learner.schoolAccountId));
    const cancelled = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/products/${setup.product.publicId}/customers/${account!.publicId}/subscription/cancel`,
      headers: {
        cookie: setup.world.owner.sessionCookie,
        "x-school-id": setup.world.schoolA.publicId,
      },
    });
    expect(cancelled.status).toBe(200);
    expect(await emails(setup, "subscription-cancelled:")).toHaveLength(1);
    expect(
      (await ownerNotifications(setup)).filter((row) => row.title.includes("cancelled")),
    ).toHaveLength(0);
    await setup.runtime.close();
  });
});

describe("purchaseSubscription", () => {
  const now = new Date("2026-04-02T00:00:00.000Z");
  const later = new Date(now.getTime() + 5 * DAY);
  const running = {
    status: "active" as const,
    cancelAt: null,
    currentPeriodEnd: later,
    cancelScheduled: false,
    replaced: false,
    trialEndsAt: null,
    trialConvertedAt: null,
  };

  it("is active until cancelled, then runs out at its end", () => {
    expect(purchaseSubscription(running, now)).toEqual({ status: "active", accessUntil: null });
    expect(purchaseSubscription({ ...running, cancelScheduled: true }, now)).toEqual({
      status: "cancelling",
      accessUntil: later.toISOString(),
    });
  });

  it("keeps a cancelled trial running when the provider ended it at once", () => {
    const trial = { ...running, status: "cancelled" as const, trialEndsAt: later };
    expect(purchaseSubscription({ ...trial, cancelAt: later }, now).status).toBe("cancelling");
    // Staff removed the learner: the access ended then.
    expect(purchaseSubscription({ ...trial, cancelAt: now }, now).status).toBe("ended");
  });

  it("is overdue while a failed renewal is retried, whatever was scheduled", () => {
    const overdue = { ...running, status: "past_due" as const, cancelScheduled: true };
    expect(purchaseSubscription(overdue, now)).toEqual({
      status: "past_due",
      accessUntil: null,
    });
    expect(purchaseSubscription({ ...overdue, replaced: true }, now).status).toBe("ended");
  });

  it("has ended once cancelled, expired or replaced by another plan", () => {
    expect(purchaseSubscription({ ...running, status: "cancelled" }, now).status).toBe("ended");
    expect(purchaseSubscription({ ...running, status: "expired" }, now).status).toBe("ended");
    expect(
      purchaseSubscription({ ...running, replaced: true, cancelScheduled: true }, now),
    ).toEqual({ status: "ended", accessUntil: null });
  });
});
