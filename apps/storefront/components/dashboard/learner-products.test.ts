import { describe, expect, test } from "bun:test";
import type { ProductSubscription } from "@courselit/api-contract";
import { cancelConfirmMessage, subscriptionSummaryMessage } from "./learner-products";

function subscription(overrides: Partial<ProductSubscription> = {}): ProductSubscription {
  return {
    id: "sub_1",
    planKind: "subscription",
    status: "active",
    provider: "stripe",
    currentPeriodEnd: "2027-01-10T00:00:00.000Z",
    accessUntil: null,
    installmentCount: null,
    installmentsPaid: null,
    learnerCanCancel: true,
    trialing: false,
    trialEndsAt: null,
    trialConvertedAt: null,
    ...overrides,
  };
}

describe("subscriptionSummaryMessage", () => {
  test("a free trial names its end, not a renewal", () => {
    expect(
      subscriptionSummaryMessage(
        subscription({ trialing: true, trialEndsAt: "2026-12-21T00:00:00.000Z" }),
      ),
    ).toEqual({ key: "trialEnds", date: "2026-12-21T00:00:00.000Z" });
  });

  test("a converted trial reads as an ordinary renewal", () => {
    expect(
      subscriptionSummaryMessage(
        subscription({
          trialEndsAt: "2026-12-21T00:00:00.000Z",
          trialConvertedAt: "2026-12-21T00:00:00.000Z",
        }),
      ),
    ).toEqual({ key: "activeRenews", date: "2027-01-10T00:00:00.000Z" });
  });

  test("a cancelled trial shows when access ends", () => {
    expect(
      subscriptionSummaryMessage(
        subscription({
          status: "cancelling",
          trialing: true,
          trialEndsAt: "2026-12-21T00:00:00.000Z",
          accessUntil: "2026-12-21T00:00:00.000Z",
        }),
      ),
    ).toEqual({ key: "cancellingUntil", date: "2026-12-21T00:00:00.000Z" });
  });

  test("installment plans count payments", () => {
    expect(
      subscriptionSummaryMessage(
        subscription({ planKind: "installment", installmentCount: 3, installmentsPaid: 1 }),
      ),
    ).toEqual({ key: "installmentsPaid", paid: 1, count: 3 });
  });
});

describe("cancelConfirmMessage", () => {
  test("during a free trial it says the trial runs to its end", () => {
    expect(
      cancelConfirmMessage(
        subscription({ trialing: true, trialEndsAt: "2026-12-21T00:00:00.000Z" }),
      ),
    ).toEqual({ key: "confirmBodyTrial", date: "2026-12-21T00:00:00.000Z" });
  });

  test("a paying subscription keeps access to the period's end", () => {
    expect(cancelConfirmMessage(subscription())).toEqual({
      key: "confirmBodyUntil",
      date: "2027-01-10T00:00:00.000Z",
    });
  });

  test("without a period end it falls back to the general body", () => {
    expect(cancelConfirmMessage(subscription({ currentPeriodEnd: null }))).toEqual({
      key: "confirmBody",
    });
  });
});
