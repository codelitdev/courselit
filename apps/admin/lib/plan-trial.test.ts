import { describe, expect, it } from "bun:test";
import type { TrialCapability } from "@courselit/api-contract/payment-trials";
import {
  initialTrialForm,
  planTrialCapability,
  trialBody,
  trialControls,
  trialErrorMessage,
  trialIssueText,
  trialSummary,
} from "./plan-trial";

const stripe: TrialCapability = {
  supported: true,
  paymentMethod: "optional",
  maxDays: 90,
  trialDiscounts: false,
};
const razorpay: TrialCapability = {
  supported: true,
  paymentMethod: "always",
  maxDays: 30,
  trialDiscounts: false,
};
const unsupported: TrialCapability = {
  supported: false,
  reason: "no_payment_provider",
};
const on = { enabled: true, days: "7", requiresCard: false };

describe("planTrialCapability", () => {
  it("is unsupported without a fully configured provider", () => {
    expect(planTrialCapability(null).supported).toBe(false);
    expect(planTrialCapability({ provider: null }).supported).toBe(false);
    expect(
      planTrialCapability({
        provider: "stripe",
        stripe: { publishableKey: "pk", secretConfigured: false },
        trials: stripe,
      }).supported,
    ).toBe(false);
  });

  it("uses the API's capability when it sends one", () => {
    expect(
      planTrialCapability({
        provider: "razorpay",
        razorpay: { keyId: "rzp", secretConfigured: true },
        trials: razorpay,
      }),
    ).toEqual(razorpay);
  });

  it("falls back to the shared table for the provider", () => {
    const capability = planTrialCapability({
      provider: "stripe",
      stripe: { publishableKey: "pk", secretConfigured: true },
    });
    expect(capability).toMatchObject({ supported: true, paymentMethod: "optional" });
  });
});

describe("trialControls", () => {
  it("shows nothing for plans that aren't subscriptions", () => {
    for (const kind of ["free", "one_time", "installment"]) {
      expect(trialControls({ kind, capability: stripe })).toEqual({ show: false });
    }
  });

  it("shows nothing when the provider can't offer trials", () => {
    expect(trialControls({ kind: "subscription", capability: unsupported })).toEqual({
      show: false,
    });
  });

  it("offers the card choice only when the provider allows trials without one", () => {
    expect(trialControls({ kind: "subscription", capability: stripe })).toEqual({
      show: true,
      maxDays: 90,
      showCardOption: true,
      blockedReason: null,
    });
    expect(trialControls({ kind: "subscription", capability: razorpay })).toMatchObject(
      {
        show: true,
        maxDays: 30,
        showCardOption: false,
      },
    );
  });

  it("blocks trials for a community that approves members", () => {
    const controls = trialControls({
      kind: "subscription",
      capability: stripe,
      communityRequiresApproval: true,
    });
    expect(controls.show && controls.blockedReason).toContain("approves new members");
  });
});

describe("initialTrialForm", () => {
  it("starts off with a 7-day, card-required trial", () => {
    expect(initialTrialForm(null)).toEqual({
      enabled: false,
      days: "7",
      requiresCard: true,
    });
  });

  it("loads a plan's trial", () => {
    expect(
      initialTrialForm({ trialDays: 14, trialRequiresPaymentMethod: false }),
    ).toEqual({ enabled: true, days: "14", requiresCard: false });
  });
});

describe("trialBody", () => {
  it("leaves an untouched trial out, so renaming a plan can't turn it back on", () => {
    // Saved on Stripe without a card; the school now uses Razorpay, which
    // always needs one, so checkout drops this trial.
    const initial = initialTrialForm({ trialDays: 7, trialRequiresPaymentMethod: false });
    expect(
      trialBody({
        kind: "subscription",
        capability: razorpay,
        form: initial,
        initial,
        hadTrial: true,
      }),
    ).toEqual({ body: {} });
    // Turning it off and on again before saving sends it, with a card.
    expect(
      trialBody({
        kind: "subscription",
        capability: razorpay,
        form: initial,
        initial,
        touched: true,
        hadTrial: true,
      }),
    ).toEqual({ body: { trialDays: 7, trialRequiresPaymentMethod: true } });
    // Changing it sends it, with the card the provider needs.
    expect(
      trialBody({
        kind: "subscription",
        capability: razorpay,
        form: { ...initial, days: "10" },
        initial,
        hadTrial: true,
      }),
    ).toEqual({ body: { trialDays: 10, trialRequiresPaymentMethod: true } });
    // Turning it off still clears it.
    expect(
      trialBody({
        kind: "subscription",
        capability: razorpay,
        form: { ...initial, enabled: false },
        initial,
        hadTrial: true,
      }),
    ).toEqual({ body: { trialDays: null } });
  });

  it("clears the trial on plans that aren't subscriptions", () => {
    expect(
      trialBody({ kind: "one_time", capability: stripe, form: on, hadTrial: true }),
    ).toEqual({ body: { trialDays: null } });
  });

  it("sends null when the trial is turned off", () => {
    expect(
      trialBody({
        kind: "subscription",
        capability: stripe,
        form: { ...on, enabled: false },
        hadTrial: true,
      }),
    ).toEqual({ body: { trialDays: null } });
  });

  it("sends the length and card choice", () => {
    expect(
      trialBody({
        kind: "subscription",
        capability: stripe,
        form: on,
        hadTrial: false,
      }),
    ).toEqual({ body: { trialDays: 7, trialRequiresPaymentMethod: false } });
  });

  it("always requires a card when the provider needs one", () => {
    expect(
      trialBody({
        kind: "subscription",
        capability: razorpay,
        form: on,
        hadTrial: false,
      }),
    ).toEqual({ body: { trialDays: 7, trialRequiresPaymentMethod: true } });
  });

  it("refuses lengths outside 1 to the provider's limit", () => {
    for (const days of ["0", "31", "2.5", ""]) {
      const result = trialBody({
        kind: "subscription",
        capability: razorpay,
        form: { ...on, days },
        hadTrial: false,
      });
      expect(result).toEqual({
        error: "Trial length must be a whole number of days from 1 to 30.",
      });
    }
  });

  it("keeps a trial the provider can't offer until it's removed", () => {
    expect(
      trialBody({
        kind: "subscription",
        capability: unsupported,
        form: on,
        hadTrial: true,
      }),
    ).toEqual({ body: {} });
    expect(
      trialBody({
        kind: "subscription",
        capability: unsupported,
        form: { ...on, enabled: false },
        hadTrial: true,
      }),
    ).toEqual({ body: { trialDays: null } });
    expect(
      trialBody({
        kind: "subscription",
        capability: unsupported,
        form: { ...on, enabled: false },
        hadTrial: false,
      }),
    ).toEqual({ body: {} });
  });

  it("keeps a blocked community's existing trial unless it's turned off", () => {
    expect(
      trialBody({
        kind: "subscription",
        capability: stripe,
        form: on,
        hadTrial: true,
        blocked: true,
      }),
    ).toEqual({ body: {} });
    expect(
      trialBody({
        kind: "subscription",
        capability: stripe,
        form: { ...on, enabled: false },
        hadTrial: true,
        blocked: true,
      }),
    ).toEqual({ body: { trialDays: null } });
  });
});

describe("trialSummary", () => {
  const plan = {
    kind: "subscription",
    amountMinor: 2900,
    billingInterval: "month" as const,
    trialDays: 7,
  };

  it("reads as the trial, then the price", () => {
    expect(trialSummary(plan, "USD")).toBe("7-day free trial, then $29.00/month");
    expect(trialSummary({ ...plan, billingInterval: "year" }, "USD")).toBe(
      "7-day free trial, then $29.00/year",
    );
  });

  it("works out the interval from the yearly amount", () => {
    expect(
      trialSummary(
        { ...plan, billingInterval: null, subscriptionYearlyAmount: 29 },
        "USD",
      ),
    ).toBe("7-day free trial, then $29.00/year");
  });

  it("is null without a trial or for other plans", () => {
    expect(trialSummary({ ...plan, trialDays: null }, "USD")).toBeNull();
    expect(trialSummary({ ...plan, kind: "one_time" }, "USD")).toBeNull();
  });
});

describe("trial messages", () => {
  it("explains each trial issue", () => {
    expect(trialIssueText(null)).toBeNull();
    expect(trialIssueText("trial_needs_open_community")).toContain(
      "approves new members",
    );
    expect(trialIssueText("trial_unsupported")).toContain("can't offer free trials");
    expect(trialIssueText("trial_days_out_of_range")).toContain("this long");
    expect(trialIssueText("trial_requires_payment_method")).toContain("needs a card");
    expect(trialIssueText("something_new")).toContain("without it");
  });

  it("maps the API's trial refusals", () => {
    expect(trialErrorMessage({ reason: "trial_needs_open_community" })).toContain(
      "member approval",
    );
    expect(trialErrorMessage({ reason: "validation_failed" })).toBeNull();
    expect(trialErrorMessage(null)).toBeNull();
  });

  it("shows the provider's reason when the webhook re-sync fails", () => {
    const text = trialErrorMessage({
      reason: "payment_webhook_failed",
      message: "Couldn't register the webhook with Stripe: Key revoked.",
    });
    expect(text).toContain("Key revoked");
    expect(text).toContain("payment settings");
    expect(trialErrorMessage({ reason: "payment_webhook_failed" })).toContain(
      "couldn't be updated",
    );
  });
});
