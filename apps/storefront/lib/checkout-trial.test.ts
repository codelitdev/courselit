import { describe, expect, it } from "bun:test";
import {
  type CheckoutTrialSession,
  checkoutTrialNotes,
  checkoutTrialState,
  dueTodayMinor,
  pickerPlan,
  startsTrial,
} from "./checkout-trial";

const offered: CheckoutTrialSession = {
  planType: "subscription",
  trialDays: 7,
  trialAvailable: true,
  firstChargeAt: "2026-12-18T10:00:00.000Z",
  trialRequiresPaymentMethod: true,
};

describe("checkoutTrialState", () => {
  it("starts the trial when the signed-in learner still has it", () => {
    const state = checkoutTrialState(offered, { signedIn: true });
    expect(state).toEqual({
      kind: "available",
      days: 7,
      firstChargeAt: new Date("2026-12-18T10:00:00.000Z"),
      requiresPaymentMethod: true,
    });
    expect(startsTrial(state)).toBe(true);
  });

  it("says the trial is used for a signed-in learner who can't start it", () => {
    const state = checkoutTrialState(
      { ...offered, trialAvailable: false },
      { signedIn: true },
    );
    expect(state).toEqual({ kind: "used", days: 7 });
    expect(startsTrial(state)).toBe(false);
  });

  it("never says the trial is used when the session dropped it for another reason", () => {
    // The API sends no trial days when the checkout has no trial for a
    // reason other than the learner having used theirs (a code, a free price).
    const state = checkoutTrialState(
      { ...offered, trialDays: null, trialAvailable: false, firstChargeAt: null },
      { signedIn: true },
    );
    expect(state).toEqual({ kind: "none" });
    expect(checkoutTrialNotes(state)).toEqual([]);
    expect(pickerPlan({ id: "p", trialDays: 14 }, state)).toEqual({
      id: "p",
      trialDays: 14,
    });
  });

  it("only advertises the trial before anyone signs in", () => {
    for (const signedIn of [false, undefined]) {
      expect(
        checkoutTrialState({ ...offered, trialAvailable: false }, { signedIn }),
      ).toEqual({ kind: "advertised", days: 7 });
    }
  });

  it("has no trial without trial days or on other plan types", () => {
    expect(
      checkoutTrialState({ ...offered, trialDays: null }, { signedIn: true }),
    ).toEqual({
      kind: "none",
    });
    expect(
      checkoutTrialState({ ...offered, trialDays: 0 }, { signedIn: true }),
    ).toEqual({
      kind: "none",
    });
    expect(
      checkoutTrialState({ ...offered, planType: "onetime" }, { signedIn: true }),
    ).toEqual({
      kind: "none",
    });
  });

  it("drops a first charge date it can't read", () => {
    const state = checkoutTrialState(
      { ...offered, firstChargeAt: "not a date" },
      { signedIn: true },
    );
    expect(state.kind === "available" && state.firstChargeAt).toBeNull();
    expect(
      checkoutTrialState({ ...offered, firstChargeAt: null }, { signedIn: true }),
    ).toMatchObject({ kind: "available", firstChargeAt: null });
  });
});

describe("dueTodayMinor", () => {
  it("is nothing when the trial starts, while the session keeps the later price", () => {
    const session = { amountMinor: 2900 };
    expect(
      dueTodayMinor(session, checkoutTrialState(offered, { signedIn: true })),
    ).toBe(0);
    expect(session.amountMinor).toBe(2900);
  });

  it("is the session's amount otherwise", () => {
    const used = checkoutTrialState(
      { ...offered, trialAvailable: false },
      { signedIn: true },
    );
    expect(dueTodayMinor({ amountMinor: 2900 }, used)).toBe(2900);
    expect(dueTodayMinor({ amountMinor: 2900 }, { kind: "none" })).toBe(2900);
  });
});

describe("pickerPlan", () => {
  const plan = { id: "monthly", trialDays: 7 };

  it("drops the trial from every plan once the learner's is used", () => {
    expect(pickerPlan(plan, { kind: "used", days: 14 })).toEqual({
      id: "monthly",
      trialDays: null,
    });
  });

  it("keeps the trial otherwise", () => {
    expect(pickerPlan(plan, { kind: "advertised", days: 7 })).toBe(plan);
    expect(pickerPlan(plan, { kind: "none" })).toBe(plan);
    expect(pickerPlan(plan, checkoutTrialState(offered, { signedIn: true }))).toBe(
      plan,
    );
  });
});

describe("checkoutTrialNotes", () => {
  const available = checkoutTrialState(offered, { signedIn: true });

  it("gives the first charge date and how to avoid it", () => {
    expect(checkoutTrialNotes(available)).toEqual([
      { key: "firstCharge", date: new Date("2026-12-18T10:00:00.000Z") },
      { key: "cancelBeforeCharge" },
    ]);
  });

  it("mentions a provider's refundable check on the payment method", () => {
    expect(checkoutTrialNotes(available, { verificationAmountMinor: 500 })).toEqual([
      { key: "firstCharge", date: new Date("2026-12-18T10:00:00.000Z") },
      { key: "cancelBeforeCharge" },
      { key: "verificationCharge", amountMinor: 500 },
    ]);
    expect(checkoutTrialNotes(available, { verificationAmountMinor: 0 })).toHaveLength(
      2,
    );
  });

  it("says no card is needed when the trial starts without one", () => {
    const noCard = checkoutTrialState(
      { ...offered, trialRequiresPaymentMethod: false },
      { signedIn: true },
    );
    expect(checkoutTrialNotes(noCard, { verificationAmountMinor: 500 })).toEqual([
      { key: "firstCharge", date: new Date("2026-12-18T10:00:00.000Z") },
      { key: "cancelBeforeCharge" },
      { key: "noCardNeeded" },
    ]);
  });

  it("skips the date lines without a first charge date", () => {
    const undated = checkoutTrialState(
      { ...offered, firstChargeAt: null },
      { signedIn: true },
    );
    expect(checkoutTrialNotes(undated)).toEqual([]);
  });

  it("tells a learner whose trial is used, and says nothing otherwise", () => {
    expect(checkoutTrialNotes({ kind: "used", days: 7 })).toEqual([
      { key: "alreadyUsed" },
    ]);
    expect(checkoutTrialNotes({ kind: "advertised", days: 7 })).toEqual([]);
    expect(checkoutTrialNotes({ kind: "none" })).toEqual([]);
  });
});
