/**
 * The free-trial contract every school payment adapter must meet
 * (docs/trial-period-during-checkouts.md, "Payment Adapter Contract"). A new
 * gateway that supports trials is done when it passes this suite: add a
 * harness for it below and its fixtures under payment-adapter-fixtures/.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  MAX_TRIAL_DAYS,
  PAYMENT_TRIAL_CAPABILITIES,
  TRIAL_METADATA_KEY,
} from "@courselit/api-contract";
import {
  paymentProviderFromSettings,
  type PaymentCheckoutInput,
  type PaymentProvider,
  type PaymentProviderName,
  type StoredPaymentSettings,
} from "./payments.js";
import stripeFixtures from "./payment-adapter-fixtures/stripe.json" with { type: "json" };
import razorpayFixtures from "./payment-adapter-fixtures/razorpay.json" with { type: "json" };

type Call = { url: string; method: string; body: string };
type Reply = (call: Call) => { status?: number; body: unknown };

type Harness = {
  name: PaymentProviderName;
  settings: StoredPaymentSettings;
  /** The provider's checkout API, for any request. */
  checkoutReply: Reply;
  fixtures: Record<string, unknown>;
  /** The subscription starting in a trial. */
  trialStarted: string[];
  /** Events of a trial checkout that are not charges. */
  notCharges: string[];
  /** The first real charge after the trial. */
  firstCharge: string;
  /** The same events without CourseLit's trial metadata, and what they map to today. */
  withoutTrial: Record<string, string>;
  /** Asserts the provider was asked for a trial of `days` days. */
  expectTrialRequested(calls: Call[], days: number, requirePaymentMethod: boolean): void;
  /** Asserts the request carried no trial. */
  expectNoTrialRequested(calls: Call[]): void;
  /** The provider's subscription status during a trial, and once lapsed. */
  trialStatus: string;
  lapsedStatus: string;
  /** Replies for a cancel at period end of a subscription still in its trial. */
  cancelDuringTrialReply: Reply;
  /** Asserts the cancel can't lead to a charge. */
  expectCancelledWithoutCharge(calls: Call[]): void;
};

const checkoutInput: PaymentCheckoutInput = {
  paymentPlan: {
    kind: "subscription",
    amountMinor: 2500,
    billingInterval: "month",
    installmentCount: null,
    providerProductId: null,
  },
  product: { id: "prd_fixture", title: "Fixture course" },
  schoolName: "Fixture School",
  customer: { email: "learner@example.com", name: "Fixture Learner" },
  currency: "USD",
  locale: "en",
  returnUrl: "http://localhost:3002/checkout?session=chk_fixture",
  metadata: { courselit_checkout_id: "chk_fixture", courselit_school_id: "sch_fixture" },
};

function formBody(calls: Call[], suffix: string): URLSearchParams {
  const call = calls.find((item) => item.url.endsWith(suffix));
  expect(call).toBeDefined();
  return new URLSearchParams(call!.body);
}

function jsonBody(calls: Call[], suffix: string): Record<string, unknown> {
  const call = calls.find((item) => item.url.endsWith(suffix) && item.method === "POST");
  expect(call).toBeDefined();
  return JSON.parse(call!.body) as Record<string, unknown>;
}

const harnesses: Harness[] = [
  {
    name: "stripe",
    settings: { provider: "stripe", stripe: { secretKey: "sk_test_fixture" } },
    checkoutReply: () => ({ body: { id: "cs_fixture", url: "https://checkout.stripe.test/cs" } }),
    fixtures: stripeFixtures,
    trialStarted: ["trialStarted", "trialStartedWithoutCard"],
    notCharges: ["trialCheckoutCompleted", "trialZeroInvoice", "trialZeroInvoiceAfterUpdate"],
    firstCharge: "firstChargeAfterTrial",
    withoutTrial: {
      plainSubscriptionCreated: "subscription.active",
      plainTrialingSubscription: "subscription.active",
      plainCheckoutCompleted: "payment.succeeded",
      plainZeroCycleInvoice: "payment.succeeded",
    },
    expectTrialRequested(calls, days, requirePaymentMethod) {
      const body = formBody(calls, "/checkout/sessions");
      expect(body.get("mode")).toBe("subscription");
      expect(body.get("subscription_data[trial_period_days]")).toBe(String(days));
      expect(body.get(`metadata[${TRIAL_METADATA_KEY}]`)).toBe(String(days));
      expect(body.get(`subscription_data[metadata][${TRIAL_METADATA_KEY}]`)).toBe(String(days));
      expect(body.get("payment_method_collection")).toBe(requirePaymentMethod ? null : "if_required");
      expect(
        body.get("subscription_data[trial_settings][end_behavior][missing_payment_method]"),
      ).toBe(requirePaymentMethod ? null : "cancel");
    },
    expectNoTrialRequested(calls) {
      const body = formBody(calls, "/checkout/sessions");
      expect(body.get("subscription_data[trial_period_days]")).toBeNull();
      expect(body.get(`metadata[${TRIAL_METADATA_KEY}]`)).toBeNull();
      expect(body.get("payment_method_collection")).toBeNull();
    },
    trialStatus: "trialing",
    lapsedStatus: "canceled",
    // Stripe ends a trialing subscription at the trial end, before any charge.
    cancelDuringTrialReply: () => ({
      body: { id: "sub_fixture", status: "trialing", cancel_at_period_end: true, cancel_at: 1765604800 },
    }),
    expectCancelledWithoutCharge(calls) {
      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe("POST");
      expect(new URLSearchParams(calls[0]!.body).get("cancel_at_period_end")).toBe("true");
    },
  },
  {
    name: "razorpay",
    settings: {
      provider: "razorpay",
      razorpay: { keyId: "rzp_test_fixture", keySecret: "rzp_secret_fixture" },
    },
    checkoutReply: (call) => ({
      body: call.url.endsWith("/plans") ? { id: "plan_fixture" } : { id: "sub_fixture" },
    }),
    fixtures: razorpayFixtures,
    trialStarted: ["trialStarted"],
    notCharges: ["authorisationFailed", "authorisationRefunded"],
    firstCharge: "firstChargeAfterTrial",
    withoutTrial: {
      plainSubscriptionAuthenticated: "payment.ignored",
      plainPaymentFailed: "payment.failed",
      plainRefundWithoutInvoice: "payment.refunded",
    },
    expectTrialRequested(calls, days) {
      const body = jsonBody(calls, "/subscriptions");
      const startAt = Number(body.start_at);
      const expected = Math.floor(Date.now() / 1000) + days * 86_400;
      expect(Math.abs(startAt - expected)).toBeLessThanOrEqual(5);
      expect(body.addons).toBeUndefined();
      expect(body.upfront_amount).toBeUndefined();
      expect((body.notes as Record<string, string>)[TRIAL_METADATA_KEY]).toBe(String(days));
    },
    expectNoTrialRequested(calls) {
      const body = jsonBody(calls, "/subscriptions");
      expect(body.start_at).toBeUndefined();
      expect((body.notes as Record<string, string>)[TRIAL_METADATA_KEY]).toBeUndefined();
    },
    trialStatus: "authenticated",
    lapsedStatus: "cancelled",
    // Razorpay refuses a cycle-end cancel before the first charge.
    cancelDuringTrialReply: (call) => {
      if (call.method === "GET") {
        return {
          body: { id: "sub_fixture", status: "authenticated", notes: { [TRIAL_METADATA_KEY]: "7" } },
        };
      }
      const atCycleEnd = (JSON.parse(call.body) as { cancel_at_cycle_end?: number }).cancel_at_cycle_end;
      return atCycleEnd
        ? {
            status: 400,
            body: { error: { description: "Cannot cancel the subscription at cycle end as no billing cycle is going on" } },
          }
        : { body: { id: "sub_fixture", status: "cancelled" } };
    },
    expectCancelledWithoutCharge(calls) {
      const last = calls.at(-1)!;
      expect(last.url).toEndWith("/subscriptions/sub_fixture/cancel");
      expect(JSON.parse(last.body)).toEqual({ cancel_at_cycle_end: 0 });
    },
  },
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(reply: Reply): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input, init) => {
    const call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    const { status = 200, body } = reply(call);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

function parse(provider: PaymentProvider, fixtures: Record<string, unknown>, key: string) {
  expect(fixtures[key]).toBeDefined();
  return provider.parseWebhook(JSON.stringify(fixtures[key]), {});
}

for (const harness of harnesses) {
  describe.serial(`${harness.name} adapter: trial contract`, () => {
    const provider = () => paymentProviderFromSettings(harness.settings)!;

    it("declares its trial capability from the shared table", () => {
      const trials = provider().trials;
      expect(trials).toEqual(PAYMENT_TRIAL_CAPABILITIES[harness.name]);
      if (!trials.supported) {
        expect(trials.reason.length).toBeGreaterThan(0);
        return;
      }
      expect(["always", "optional"]).toContain(trials.paymentMethod);
      expect(trials.maxDays).toBeGreaterThanOrEqual(1);
      expect(trials.maxDays).toBeLessThanOrEqual(MAX_TRIAL_DAYS);
      expect(typeof trials.trialDiscounts).toBe("boolean");
    });

    it("asks the provider for the trial and marks the checkout", async () => {
      const calls = mockFetch(harness.checkoutReply);
      await provider().createCheckout({
        ...checkoutInput,
        trial: { days: 14, requirePaymentMethod: true },
      });
      harness.expectTrialRequested(calls, 14, true);
    });

    it("starts a trial without a payment method only when it can", async () => {
      const calls = mockFetch(harness.checkoutReply);
      const trials = provider().trials;
      const attempt = provider().createCheckout({
        ...checkoutInput,
        trial: { days: 7, requirePaymentMethod: false },
      });
      if (trials.supported && trials.paymentMethod === "optional") {
        await attempt;
        harness.expectTrialRequested(calls, 7, false);
      } else {
        await expect(attempt).rejects.toThrow("trial_requires_payment_method");
        expect(calls).toHaveLength(0);
      }
    });

    it("leaves checkouts without a trial unchanged", async () => {
      const calls = mockFetch(harness.checkoutReply);
      await provider().createCheckout(checkoutInput);
      harness.expectNoTrialRequested(calls);
    });

    it("refuses trials it can't honour before calling the provider", async () => {
      const calls = mockFetch(harness.checkoutReply);
      const trial = { days: 7, requirePaymentMethod: true };
      const refused: Array<[PaymentCheckoutInput, string]> = [
        [
          { ...checkoutInput, paymentPlan: { ...checkoutInput.paymentPlan, kind: "one_time", billingInterval: null }, trial },
          "trial_requires_subscription_plan",
        ],
        [
          { ...checkoutInput, paymentPlan: { ...checkoutInput.paymentPlan, kind: "installment", installmentCount: 3 }, trial },
          "trial_requires_subscription_plan",
        ],
        [{ ...checkoutInput, trial: { ...trial, days: 0 } }, "trial_days_out_of_range"],
        [{ ...checkoutInput, trial: { ...trial, days: MAX_TRIAL_DAYS + 1 } }, "trial_days_out_of_range"],
        [{ ...checkoutInput, trial: { ...trial, days: 2.5 } }, "trial_days_out_of_range"],
        [{ ...checkoutInput, trial, addOn: { title: "Extra", amountMinor: 500 } }, "trial_with_add_on"],
      ];
      const trials = provider().trials;
      if (!(trials.supported && trials.trialDiscounts)) {
        refused.push([
          { ...checkoutInput, trial, discount: { code: "SAVE", amountOffMinor: 500, payments: 1 } },
          // Razorpay refuses every partial discount, trial or not.
          harness.name === "razorpay" ? "razorpay_partial_discount_unsupported" : "trial_with_discount_unsupported",
        ]);
      }
      for (const [input, reason] of refused) {
        await expect(provider().createCheckout(input)).rejects.toThrow(reason);
      }
      expect(calls).toHaveLength(0);
    });

    it("reports a subscription created in a trial as subscription.trial_started", () => {
      for (const key of harness.trialStarted) {
        const event = parse(provider(), harness.fixtures, key);
        expect(event.eventType).toBe("subscription.trial_started");
        expect(event.data.subscription_id).toBe("sub_fixture");
        expect(event.data.trial_ends_at).toBe("2025-12-13T05:46:40.000Z");
        expect(typeof event.data.payment_method_on_file).toBe("boolean");
        expect(event.data.metadata).toMatchObject({
          courselit_checkout_id: "chk_fixture",
          [TRIAL_METADATA_KEY]: "7",
        });
      }
    });

    it("never reports a trial checkout's own completion or authorisation as a payment", () => {
      for (const key of harness.notCharges) {
        expect(parse(provider(), harness.fixtures, key).eventType).toBe("payment.ignored");
      }
    });

    it("reports the first charge after the trial as payment.succeeded on the subscription", () => {
      const event = parse(provider(), harness.fixtures, harness.firstCharge);
      expect(event.eventType).toBe("payment.succeeded");
      expect(event.data.subscription_id).toBe("sub_fixture");
      expect(event.data.invoice_id).toBeTruthy();
      expect(Number(event.data.amount)).toBeGreaterThan(0);
    });

    it("maps events without CourseLit's trial metadata as before", () => {
      for (const [key, eventType] of Object.entries(harness.withoutTrial)) {
        const event = parse(provider(), harness.fixtures, key);
        expect(event.eventType).toBe(eventType);
        expect(event.data.trial_ends_at ?? null).toBeNull();
      }
    });

    it("treats a subscription in its trial as valid, and a lapsed one as not", async () => {
      mockFetch(() => ({ body: { id: "sub_fixture", status: harness.trialStatus } }));
      expect(await provider().validateSubscription!("sub_fixture")).toBe(true);
      mockFetch(() => ({ body: { id: "sub_fixture", status: harness.lapsedStatus } }));
      expect(await provider().validateSubscription!("sub_fixture")).toBe(false);
    });

    it("cancels during the trial without a charge", async () => {
      const calls = mockFetch(harness.cancelDuringTrialReply);
      await provider().cancelSubscription!("sub_fixture", { atPeriodEnd: true });
      harness.expectCancelledWithoutCharge(calls);
    });
  });
}
