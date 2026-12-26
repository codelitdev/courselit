import { describe, expect, it } from "bun:test";
import {
  PAYMENT_TRIAL_CAPABILITIES,
  type TrialCapability,
  trialVerificationAmountMinor,
} from "@courselit/api-contract";
import {
  planTrialIssue,
  publicTrialFields,
  resolvePlanTrial,
  sameProviderAccount,
  staffTrialFields,
  withWebhook,
} from "./plan-trials.js";

const STRIPE = PAYMENT_TRIAL_CAPABILITIES.stripe;
/** A provider whose learners can add a card later (none can for now, #1372). */
const OPTIONAL_CARD: TrialCapability = { ...STRIPE, paymentMethod: "optional" };
const RAZORPAY = PAYMENT_TRIAL_CAPABILITIES.razorpay;
const NONE: TrialCapability = { supported: false, reason: "no_payment_provider" };

const plan = (
  over: Partial<{
    kind: "subscription" | "one_time";
    trialDays: number | null;
    trialRequiresPaymentMethod: boolean;
  }> = {},
) => ({
  kind: "subscription" as "subscription" | "one_time",
  trialDays: 7 as number | null,
  trialRequiresPaymentMethod: true,
  ...over,
});

function reasonOf(result: ReturnType<typeof resolvePlanTrial>) {
  return result.ok ? null : [result.error.code, result.error.safeDetails?.reason];
}

describe("resolvePlanTrial", () => {
  it("defaults to no trial and a required card", () => {
    expect(
      resolvePlanTrial({}, { kind: "subscription", current: null, capability: STRIPE }),
    ).toEqual({
      ok: true,
      value: { trialDays: null, trialRequiresPaymentMethod: true },
    });
  });

  it("refuses a trial on other kinds and clears one when the kind changes", () => {
    expect(
      reasonOf(
        resolvePlanTrial(
          { trialDays: 7 },
          { kind: "one_time", current: null, capability: STRIPE },
        ),
      ),
    ).toEqual(["validation_failed", "trial_needs_subscription"]);
    expect(
      resolvePlanTrial({}, { kind: "one_time", current: plan(), capability: STRIPE }),
    ).toMatchObject({ ok: true, value: { trialDays: null } });
    expect(
      resolvePlanTrial(
        { trialDays: null },
        { kind: "one_time", current: plan(), capability: STRIPE },
      ).ok,
    ).toBe(true);
  });

  it("applies the provider's limits to a new or changed trial", () => {
    const resolve = (
      input: Parameters<typeof resolvePlanTrial>[0],
      capability: TrialCapability,
    ) =>
      reasonOf(
        resolvePlanTrial(input, { kind: "subscription", current: null, capability }),
      );
    expect(resolve({ trialDays: 7 }, NONE)).toEqual([
      "validation_failed",
      "trial_unsupported",
    ]);
    expect(resolve({ trialDays: 0 }, STRIPE)).toEqual([
      "validation_failed",
      "trial_days_out_of_range",
    ]);
    expect(resolve({ trialDays: 31 }, { ...STRIPE, maxDays: 30 })).toEqual([
      "validation_failed",
      "trial_days_out_of_range",
    ]);
    expect(
      resolve({ trialDays: 7, trialRequiresPaymentMethod: false }, RAZORPAY),
    ).toEqual(["validation_failed", "trial_requires_payment_method"]);
    expect(
      resolve({ trialDays: 7, trialRequiresPaymentMethod: false }, OPTIONAL_CARD),
    ).toBeNull();
    expect(resolve({ trialDays: 7, trialRequiresPaymentMethod: false }, STRIPE)).toEqual([
      "validation_failed",
      "trial_requires_payment_method",
    ]);
    // No trial: the card flag alone is never refused.
    expect(resolve({ trialRequiresPaymentMethod: false }, RAZORPAY)).toBeNull();
  });

  it("refuses a new trial on a community that requires approval with a conflict", () => {
    expect(
      reasonOf(
        resolvePlanTrial(
          { trialDays: 7 },
          {
            kind: "subscription",
            current: null,
            capability: STRIPE,
            requiresApproval: true,
          },
        ),
      ),
    ).toEqual(["conflict", "trial_needs_open_community"]);
  });

  it("keeps an unchanged trial the provider or community no longer allows", () => {
    const current = plan({ trialRequiresPaymentMethod: false });
    expect(
      resolvePlanTrial(
        { trialDays: 7 },
        {
          kind: "subscription",
          current,
          capability: RAZORPAY,
          requiresApproval: true,
        },
      ),
    ).toEqual({ ok: true, value: { trialDays: 7, trialRequiresPaymentMethod: false } });
  });
});

describe("plan trial responses", () => {
  it("names why checkout can't offer a trial", () => {
    expect(planTrialIssue(plan(), STRIPE)).toBeNull();
    expect(planTrialIssue(plan({ trialDays: null }), NONE)).toBeNull();
    expect(planTrialIssue(plan({ kind: "one_time" }), NONE)).toBeNull();
    expect(planTrialIssue(plan(), NONE)).toBe("trial_unsupported");
    expect(planTrialIssue(plan({ trialRequiresPaymentMethod: false }), RAZORPAY)).toBe(
      "trial_requires_payment_method",
    );
    expect(planTrialIssue(plan(), STRIPE, { requiresApproval: true })).toBe(
      "trial_needs_open_community",
    );
  });

  it("gives staff the stored trial and visitors only the offered one", () => {
    const noCard = plan({ trialRequiresPaymentMethod: false });
    expect(staffTrialFields(noCard, RAZORPAY)).toEqual({
      trialDays: 7,
      trialRequiresPaymentMethod: false,
      trialIssue: "trial_requires_payment_method",
    });
    expect(publicTrialFields(noCard, RAZORPAY)).toEqual({
      trialDays: null,
      trialRequiresPaymentMethod: true,
    });
    expect(publicTrialFields(noCard, OPTIONAL_CARD)).toEqual({
      trialDays: 7,
      trialRequiresPaymentMethod: false,
    });
    expect(
      publicTrialFields(plan(), STRIPE, { requiresApproval: true }).trialDays,
    ).toBeNull();
  });
});

describe("trialVerificationAmountMinor", () => {
  it("is Razorpay's ₹5 in INR, and nothing elsewhere", () => {
    expect(trialVerificationAmountMinor(RAZORPAY, "inr")).toBe(500);
    expect(trialVerificationAmountMinor(RAZORPAY, "USD")).toBeNull();
    expect(trialVerificationAmountMinor(STRIPE, "INR")).toBeNull();
    expect(trialVerificationAmountMinor(NONE, "INR")).toBeNull();
  });
});

describe("webhook re-sync merge", () => {
  const stripe = { provider: "stripe" as const, stripe: { secretKey: "sk_1" } };
  const razorpay = {
    provider: "razorpay" as const,
    razorpay: { keyId: "rzp_1", keySecret: "secret_1" },
  };

  it("matches only the same provider and API keys", () => {
    expect(sameProviderAccount(stripe, { ...stripe }, "stripe")).toBe(true);
    expect(
      sameProviderAccount(stripe, { ...stripe, provider: "razorpay" }, "stripe"),
    ).toBe(false);
    expect(
      sameProviderAccount(
        stripe,
        { provider: "stripe", stripe: { secretKey: "sk_2" } },
        "stripe",
      ),
    ).toBe(false);
    expect(sameProviderAccount(stripe, { provider: "stripe" }, "stripe")).toBe(false);
    expect(sameProviderAccount(razorpay, { ...razorpay }, "razorpay")).toBe(true);
    expect(
      sameProviderAccount(
        razorpay,
        { provider: "razorpay", razorpay: { keyId: "rzp_1", keySecret: "secret_2" } },
        "razorpay",
      ),
    ).toBe(false);
  });

  it("replaces only the provider's webhook fields", () => {
    const merged = withWebhook(
      {
        provider: "stripe",
        stripe: { secretKey: "sk_1", publishableKey: "pk_1", webhookError: "Failed" },
        razorpay: { keyId: "rzp_1" },
      },
      "stripe",
      { secret: "whsec_new", endpointId: "we_new", url: "https://example.com/hook" },
    );
    expect(merged).toEqual({
      provider: "stripe",
      stripe: {
        secretKey: "sk_1",
        publishableKey: "pk_1",
        webhookSecret: "whsec_new",
        webhookEndpointId: "we_new",
        webhookUrl: "https://example.com/hook",
        webhookError: undefined,
      },
      razorpay: { keyId: "rzp_1" },
    });
  });
});
