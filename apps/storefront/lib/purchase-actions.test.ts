import { describe, expect, it } from "bun:test";
import {
  cancellationNote,
  cancelOverduePath,
  gotForFree,
  latestOfEachOrder,
  manageSubscriptionLink,
  partlyRefunded,
  purchaseGivesAccess,
  trialDate,
  trialEnded,
} from "./purchase-actions";

const purchase = {
  resourceType: "product" as const,
  resourceId: "prd_1",
  planKind: "subscription" as const,
  status: "paid" as const,
};

describe("manageSubscriptionLink", () => {
  it("points product subscriptions at their card on My products", () => {
    expect(manageSubscriptionLink(purchase)).toEqual({
      href: "/dashboard/products#product-prd_1",
      label: "Manage subscription",
    });
  });

  it("points community subscriptions at the feed, where the learner can leave", () => {
    expect(manageSubscriptionLink({ ...purchase, resourceType: "community" })).toEqual({
      href: "/dashboard",
      label: "Manage membership",
    });
  });

  it("offers nothing for other plans or unpaid purchases", () => {
    expect(manageSubscriptionLink({ ...purchase, planKind: "one_time" })).toBeNull();
    expect(manageSubscriptionLink({ ...purchase, planKind: "installment" })).toBeNull();
    expect(manageSubscriptionLink({ ...purchase, status: "refunded" })).toBeNull();
  });

  it("uses the labels it is given", () => {
    const labels = {
      manageMembership: "Gestionar membresía",
      manageSubscription: "Gestionar suscripción",
    };
    expect(manageSubscriptionLink(purchase, labels)?.label).toBe("Gestionar suscripción");
    expect(
      manageSubscriptionLink({ ...purchase, resourceType: "community" }, labels)?.label,
    ).toBe("Gestionar membresía");
  });
});

describe("a failed renewal", () => {
  const overdue = {
    ...purchase,
    subscription: { status: "past_due" as const, accessUntil: null },
  };

  it("says so, opens nothing and can be cancelled from the purchase", () => {
    expect(cancellationNote(overdue)).toEqual({ key: "pastDue" });
    expect(purchaseGivesAccess(overdue)).toBe(false);
    expect(manageSubscriptionLink(overdue)).toBeNull();
    expect(cancelOverduePath(overdue)).toBe(
      "/api/v1/learner/products/prd_1/subscription/cancel",
    );
  });

  it("leaves the community, for installments too", () => {
    const community = { ...overdue, resourceType: "community" as const, resourceId: "com_1" };
    const path = "/api/v1/learner/communities/com_1/leave";
    expect(cancelOverduePath(community)).toBe(path);
    expect(cancelOverduePath({ ...community, planKind: "installment" })).toBe(path);
  });

  it("offers no cancellation learners don't have, or no longer need", () => {
    expect(cancelOverduePath({ ...overdue, planKind: "installment" })).toBeNull();
    expect(cancelOverduePath({ ...overdue, status: "refunded" })).toBeNull();
    expect(cancelOverduePath(purchase)).toBeNull();
  });
});

describe("partlyRefunded", () => {
  it("is true only for paid purchases with some money given back", () => {
    expect(partlyRefunded({ status: "paid", refundedAmountMinor: 200 })).toBe(true);
    expect(partlyRefunded({ status: "paid", refundedAmountMinor: 0 })).toBe(false);
    expect(partlyRefunded({ status: "refunded", refundedAmountMinor: 1000 })).toBe(
      false,
    );
  });
});

describe("free trials", () => {
  const now = new Date("2026-04-05T00:00:00.000Z");
  const trial = {
    ...purchase,
    status: "trialing" as const,
    trialEndsAt: "2026-04-08T00:00:00.000Z",
  };
  const ended = { ...trial, trialEndsAt: "2026-04-01T00:00:00.000Z" };

  it("manages a running trial like a paid subscription", () => {
    expect(manageSubscriptionLink(trial, undefined, now)).toEqual({
      href: "/dashboard/products#product-prd_1",
      label: "Manage subscription",
    });
    expect(
      manageSubscriptionLink({ ...trial, resourceType: "community" }, undefined, now)
        ?.href,
    ).toBe("/dashboard");
    expect(purchaseGivesAccess(trial, now)).toBe(true);
    expect(trialEnded(trial, now)).toBe(false);
  });

  it("offers nothing once the trial ended unpaid", () => {
    expect(trialEnded(ended, now)).toBe(true);
    expect(purchaseGivesAccess(ended, now)).toBe(false);
    expect(manageSubscriptionLink(ended, undefined, now)).toBeNull();
  });

  it("offers nothing for a trial whose access was removed before its end", () => {
    const removed = { ...trial, trialEndedAt: "2026-04-03T00:00:00.000Z" };
    expect(trialEnded(removed, now)).toBe(true);
    expect(purchaseGivesAccess(removed, now)).toBe(false);
    expect(manageSubscriptionLink(removed, undefined, now)).toBeNull();
    expect(trialDate(removed)).toBe("2026-04-03T00:00:00.000Z");
    expect(trialDate(trial)).toBe("2026-04-08T00:00:00.000Z");
  });

  it("never calls a payment an ended trial", () => {
    expect(trialEnded(purchase, now)).toBe(false);
    expect(purchaseGivesAccess(purchase, now)).toBe(true);
  });
});

describe("gotForFree", () => {
  const free = { planKind: "free" as const, status: "paid" as const, amountMinor: 0 };

  it("is a free plan that cost nothing", () => {
    expect(gotForFree(free)).toBe(true);
  });

  it("is not a paid plan, a free plan with a paid add-on or a failed order", () => {
    expect(gotForFree({ ...free, planKind: "one_time" })).toBe(false);
    expect(gotForFree({ ...free, amountMinor: 500 })).toBe(false);
    expect(gotForFree({ ...free, status: "failed" })).toBe(false);
  });
});

describe("cancelled subscriptions", () => {
  const until = "2027-01-01T00:00:00.000Z";
  const now = new Date("2026-12-27T00:00:00.000Z");
  const cancelling = {
    ...purchase,
    subscription: { status: "cancelling" as const, accessUntil: until },
  };
  const ended = { ...purchase, subscription: { status: "ended" as const, accessUntil: null } };

  it("says until when a cancelled subscription or trial gives access", () => {
    expect(cancellationNote(cancelling, now)).toEqual({ key: "cancelledUntil", date: until });
    expect(
      cancellationNote({ ...cancelling, status: "trialing", trialEndsAt: until }, now),
    ).toEqual({ key: "cancelledUntil", date: until });
    expect(
      cancellationNote(
        { ...purchase, subscription: { status: "cancelling", accessUntil: null } },
        now,
      ),
    ).toEqual({ key: "cancelledPeriodEnd" });
    expect(purchaseGivesAccess(cancelling, now)).toBe(true);
  });

  it("offers nothing to manage once cancelled, and nothing to open once ended", () => {
    expect(manageSubscriptionLink(cancelling)).toBeNull();
    expect(manageSubscriptionLink(ended)).toBeNull();
    expect(purchaseGivesAccess(ended, now)).toBe(false);
    expect(cancellationNote(ended, now)).toEqual({ key: "subscriptionEnded" });
  });

  it("adds no note to a running subscription, a refund or an ended trial", () => {
    expect(
      cancellationNote({ ...purchase, subscription: { status: "active", accessUntil: null } }, now),
    ).toBeNull();
    expect(cancellationNote({ ...ended, status: "refunded" }, now)).toBeNull();
    expect(
      cancellationNote({ ...ended, status: "trialing", trialEndedAt: "2026-12-20T00:00:00.000Z" }, now),
    ).toBeNull();
  });

  it("finds the latest payment of each order", () => {
    const rows = [
      { id: "inv_3", orderId: "chk_1" },
      { id: "inv_2", orderId: "chk_2" },
      { id: "inv_1", orderId: "chk_1" },
    ];
    expect([...latestOfEachOrder(rows)]).toEqual(["inv_3", "inv_2"]);
  });
});
