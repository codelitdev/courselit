import { describe, expect, it } from "bun:test";
import {
  MAX_TRIAL_DAYS,
  PAYMENT_TRIAL_CAPABILITIES,
  trialCapability,
  trialRefusal,
} from "./payment-trials.js";

describe("trialCapability", () => {
  it("returns each provider's entry from the shared table", () => {
    expect(trialCapability("stripe")).toBe(PAYMENT_TRIAL_CAPABILITIES.stripe);
    expect(trialCapability("razorpay")).toBe(PAYMENT_TRIAL_CAPABILITIES.razorpay);
  });

  it("needs a card with every provider while learners can't add one later (#1372)", () => {
    for (const capability of Object.values(PAYMENT_TRIAL_CAPABILITIES)) {
      expect(trialRefusal(capability, { days: 7, requirePaymentMethod: false })).toBe(
        "trial_requires_payment_method",
      );
    }
  });

  it("is unsupported without a provider or for an unknown one", () => {
    for (const provider of [null, undefined, "", "paypal"]) {
      expect(trialCapability(provider)).toEqual({
        supported: false,
        reason: "no_payment_provider",
      });
    }
  });

  it("never lets a provider exceed CourseLit's own limit", () => {
    for (const capability of Object.values(PAYMENT_TRIAL_CAPABILITIES)) {
      expect(capability.maxDays).toBeLessThanOrEqual(MAX_TRIAL_DAYS);
    }
  });
});

describe("trialRefusal", () => {
  const optional = { ...PAYMENT_TRIAL_CAPABILITIES.stripe, paymentMethod: "optional" as const };
  const always = PAYMENT_TRIAL_CAPABILITIES.razorpay;

  it("accepts trials within the provider's limits", () => {
    expect(trialRefusal(optional, { days: 1, requirePaymentMethod: false })).toBeNull();
    expect(trialRefusal(always, { days: MAX_TRIAL_DAYS, requirePaymentMethod: true })).toBeNull();
  });

  it("refuses every trial on an unsupported provider", () => {
    expect(
      trialRefusal({ supported: false, reason: "x" }, { days: 7, requirePaymentMethod: true }),
    ).toBe("trial_unsupported");
  });

  it("refuses lengths outside 1 to maxDays, and fractions", () => {
    const short = { ...optional, maxDays: 30 };
    for (const days of [0, -1, 31, 1.5, Number.NaN]) {
      expect(trialRefusal(short, { days, requirePaymentMethod: true })).toBe(
        "trial_days_out_of_range",
      );
    }
  });

  it("refuses a trial without a payment method where the provider always needs one", () => {
    expect(trialRefusal(always, { days: 7, requirePaymentMethod: false })).toBe(
      "trial_requires_payment_method",
    );
  });
});
