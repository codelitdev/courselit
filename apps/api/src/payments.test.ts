import { createHmac } from "node:crypto";
import { describe, expect, it } from "bun:test";
import {
  paymentProviderFromSettings,
  installmentTerms,
  paidReturnUrl,
  stripeCheckoutSessionParams,
  type PaymentCheckoutInput,
} from "./payments.js";

const checkoutInput: PaymentCheckoutInput = {
  paymentPlan: {
    kind: "one_time",
    amountMinor: 2500,
    billingInterval: null,
    installmentCount: null,
    providerProductId: null,
  },
  product: { id: "prd_test", title: "Test course" },
  customer: { email: "learner@example.com", name: "Test Learner" },
  currency: "USD",
  locale: "de",
  returnUrl: "http://localhost:3001/checkout?session=chk_test",
  metadata: {
    courselit_checkout_id: "chk_test",
    courselit_school_id: "sch_test",
  },
};

function signature(secret: string, rawBody: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

describe.serial("school payment providers", () => {
  it("creates and verifies a Stripe checkout", async () => {
    const originalFetch = globalThis.fetch;
    let request: RequestInit | undefined;
    try {
      globalThis.fetch = (async (_input, init) => {
        request = init;
        return new Response(
          JSON.stringify({ id: "cs_test", url: "https://checkout.stripe.test/cs_test" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch;

      const provider = paymentProviderFromSettings({
        provider: "stripe",
        stripe: { secretKey: "sk_test", webhookSecret: "whsec_test" },
      });
      expect(provider).not.toBeNull();
      const checkout = await provider!.createCheckout(checkoutInput);
      expect(checkout).toMatchObject({
        checkoutId: "cs_test",
        checkoutUrl: "https://checkout.stripe.test/cs_test",
        checkoutData: null,
      });
      const body = new URLSearchParams(String(request?.body));
      expect(body.get("mode")).toBe("payment");
      expect(body.get("locale")).toBe("de");
      expect(body.get("line_items[0][price_data][unit_amount]")).toBe("2500");
      expect(body.get("metadata[courselit_checkout_id]")).toBe("chk_test");

      const now = new Date("2026-09-08T00:00:00.000Z");
      const rawBody = JSON.stringify({
        id: "evt_stripe",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test",
            payment_intent: "pi_test",
            amount_total: 2500,
            currency: "usd",
            metadata: checkoutInput.metadata,
          },
        },
      });
      provider!.verifyWebhook(
        rawBody,
        {
          "stripe-signature": `t=${Math.floor(now.getTime() / 1000)},v1=${signature("whsec_test", `${Math.floor(now.getTime() / 1000)}.${rawBody}`)}`,
        },
        now,
      );
      expect(provider!.parseWebhook(rawBody, {})).toMatchObject({
        eventId: "evt_stripe",
        eventType: "payment.succeeded",
        data: {
          payment_id: "pi_test",
          amount: 2500,
          currency: "USD",
          metadata: checkoutInput.metadata,
        },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("applies a discount that ends after some payments through a single-use Stripe coupon", async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: URLSearchParams }> = [];
    try {
      globalThis.fetch = (async (input, init) => {
        const url = String(input);
        requests.push({ url, body: new URLSearchParams(String(init?.body)) });
        return new Response(
          JSON.stringify(
            url.endsWith("/v1/coupons")
              ? { id: "co_test" }
              : { id: "cs_test", url: "https://checkout.stripe.test/cs_test" },
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch;
      const provider = paymentProviderFromSettings({
        provider: "stripe",
        stripe: { secretKey: "sk_test", webhookSecret: "whsec_test" },
      });
      await provider!.createCheckout({
        ...checkoutInput,
        paymentPlan: {
          ...checkoutInput.paymentPlan,
          kind: "subscription",
          billingInterval: "year",
        },
        discount: { code: "TWOYEARS", amountOffMinor: 500, payments: 2 },
      });
      expect(requests.map((request) => request.url)).toEqual([
        "https://api.stripe.com/v1/coupons",
        "https://api.stripe.com/v1/checkout/sessions",
      ]);
      const coupon = requests[0]!.body;
      expect(coupon.get("amount_off")).toBe("500");
      expect(coupon.get("currency")).toBe("usd");
      expect(coupon.get("duration")).toBe("repeating");
      // A yearly plan: two discounted payments are 24 months.
      expect(coupon.get("duration_in_months")).toBe("24");
      expect(coupon.get("max_redemptions")).toBe("1");
      const session = requests[1]!.body;
      expect(session.get("discounts[0][coupon]")).toBe("co_test");
      expect(session.get("line_items[0][price_data][unit_amount]")).toBe("2500");

      requests.length = 0;
      await provider!.createCheckout({
        ...checkoutInput,
        paymentPlan: {
          ...checkoutInput.paymentPlan,
          kind: "subscription",
          billingInterval: "month",
        },
        discount: { code: "FIRST", amountOffMinor: 500, payments: 1 },
      });
      expect(requests[0]!.body.get("duration")).toBe("once");
      expect(requests[0]!.body.get("duration_in_months")).toBeNull();

      // A fully discounted first payment: Stripe still starts the
      // subscription, and completes the checkout with nothing to pay.
      requests.length = 0;
      await provider!.createCheckout({
        ...checkoutInput,
        paymentPlan: {
          ...checkoutInput.paymentPlan,
          kind: "subscription",
          billingInterval: "month",
        },
        discount: { code: "FIRSTFREE", amountOffMinor: 2500, payments: 1 },
      });
      expect(requests[0]!.body.get("amount_off")).toBe("2500");
      expect(requests[1]!.body.get("mode")).toBe("subscription");
      expect(
        provider!.parseWebhook(
          JSON.stringify({
            id: "evt_free_first",
            type: "checkout.session.completed",
            data: {
              object: {
                id: "cs_free",
                subscription: "sub_free",
                payment_status: "no_payment_required",
                amount_total: 0,
                currency: "usd",
                metadata: checkoutInput.metadata,
              },
            },
          }),
          {},
        ),
      ).toMatchObject({
        eventType: "payment.succeeded",
        data: { amount: 0, subscription_id: "sub_free" },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("creates Razorpay orders/subscriptions and verifies webhook signatures", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: Record<string, unknown>; authorization: string }> = [];
    try {
      globalThis.fetch = (async (input, init) => {
        const url = String(input);
        calls.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          authorization: new Headers(init?.headers).get("authorization") ?? "",
        });
        const response = url.endsWith("/plans")
          ? { id: "plan_test" }
          : url.endsWith("/subscriptions")
            ? { id: "sub_test" }
            : { id: "order_test" };
        return new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const provider = paymentProviderFromSettings({
        provider: "razorpay",
        razorpay: {
          keyId: "rzp_test",
          keySecret: "rzp_secret",
          webhookSecret: "rzp_webhook",
        },
      });
      expect(provider).not.toBeNull();
      const order = await provider!.createCheckout(checkoutInput);
      expect(order.checkoutData).toMatchObject({ provider: "razorpay", orderId: "order_test", publicKey: "rzp_test" });
      const subscription = await provider!.createCheckout({
        ...checkoutInput,
        paymentPlan: {
          ...checkoutInput.paymentPlan,
          kind: "subscription",
          billingInterval: "year",
        },
      });
      expect(subscription.checkoutData).toMatchObject({ provider: "razorpay", subscriptionId: "sub_test" });
      expect(calls[0]?.url).toEndWith("/orders");
      // Razorpay authenticates with the key id and secret as user and password.
      expect(calls[0]?.authorization).toBe(
        `Basic ${Buffer.from("rzp_test:rzp_secret").toString("base64")}`,
      );
      expect(calls[1]?.url).toEndWith("/plans");
      expect(calls[2]?.url).toEndWith("/subscriptions");
      expect(calls[2]?.body.total_count).toBe(10);

      const rawBody = JSON.stringify({
        id: "rzp_evt",
        event: "subscription.charged",
        payload: {
          payment: { entity: { id: "pay_test", amount: 2500, currency: "USD" } },
          subscription: { entity: { id: "sub_test", notes: checkoutInput.metadata } },
        },
      });
      provider!.verifyWebhook(rawBody, { "x-razorpay-signature": signature("rzp_webhook", rawBody) }, new Date());
      expect(provider!.parseWebhook(rawBody, {})).toMatchObject({
        eventId: "razorpay:rzp_evt",
        eventType: "payment.succeeded",
        data: {
          payment_id: "pay_test",
          subscription_id: "sub_test",
          checkout_id: "chk_test",
          amount: 2500,
        },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("the provider a purchase was made with", () => {
  it("stays reachable after the school switches provider", async () => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = "test-secret-that-is-at-least-thirty-two-characters";
    const { createPgliteRuntime, freezeRuntimeClock } = await import("./runtime.js");
    const { seedWorld } = await import("./seed.js");
    const { encryptIntegrationSecret } = await import("./utils/integration-secrets.js");
    const { getConfiguredPaymentProvider, getPaymentProvider } = await import("./payments.js");
    const schema = await import("./db/schema/index.js");
    const { eq } = await import("drizzle-orm");
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      // Took Stripe payments, then moved to Razorpay; the Stripe keys are kept.
      await runtime.db
        .update(schema.schools)
        .set({
          paymentSettingsEncrypted: encryptIntegrationSecret(
            JSON.stringify({
              provider: "razorpay",
              stripe: { secretKey: "sk_test_old", webhookSecret: "whsec_old" },
              razorpay: { keyId: "rzp_test", keySecret: "rzp_secret", webhookSecret: "rzp_hook" },
            }),
          ),
        })
        .where(eq(schema.schools.id, world.schoolA.id));

      expect((await getPaymentProvider(runtime.db, world.schoolA.id))?.name).toBe(
        "razorpay",
      );
      expect(
        (await getConfiguredPaymentProvider(runtime.db, world.schoolA.id, "stripe"))
          ?.name,
      ).toBe("stripe");
    } finally {
      await runtime.close();
    }
  });

  it("ignores settings saved for a provider that is no longer supported", async () => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = "test-secret-that-is-at-least-thirty-two-characters";
    const { encryptIntegrationSecret } = await import("./utils/integration-secrets.js");
    const { parseStoredPaymentSettings, paymentProviderFromSettings, providerSettingsDto } =
      await import("./payments.js");
    // Schools that chose Lemon Squeezy before it was removed.
    const settings = parseStoredPaymentSettings(
      encryptIntegrationSecret(
        JSON.stringify({
          provider: "lemonsqueezy",
          lemonsqueezy: { apiKey: "ls_key", storeId: "61817", webhookSecret: "ls_hook" },
          stripe: { publishableKey: "pk_test", secretKey: "sk_test" },
        }),
      ),
    );
    expect(settings).toEqual({ stripe: { publishableKey: "pk_test", secretKey: "sk_test" } });
    expect(paymentProviderFromSettings(settings)).toBeNull();
    const dto = providerSettingsDto(settings);
    expect(dto.provider).toBeNull();
    expect(Object.keys(dto)).toEqual(["provider", "stripe", "razorpay"]);
  });
});

describe("stripeCheckoutSessionParams", () => {
  it("names the product and the school on the line item", () => {
    const params = stripeCheckoutSessionParams({ ...checkoutInput, schoolName: " Casey Pottery " });
    expect(params["line_items[0][price_data][product_data][name]"]).toBe("Test course");
    expect(params["line_items[0][price_data][product_data][description]"]).toBe("Casey Pottery");
  });

  it("marks only the return of a learner who paid", () => {
    const params = stripeCheckoutSessionParams(checkoutInput);
    expect(params.cancel_url).toBe(checkoutInput.returnUrl);
    expect(params.success_url).toBe(paidReturnUrl(checkoutInput.returnUrl));
    expect(paidReturnUrl("https://a.test/checkout?session=cse_1")).toBe(
      "https://a.test/checkout?session=cse_1&payment=submitted",
    );
    expect(paidReturnUrl("https://a.test/done#top")).toBe(
      "https://a.test/done?payment=submitted#top",
    );
  });

  it("leaves the description out without a school name", () => {
    for (const schoolName of [undefined, "", "   "]) {
      const params = stripeCheckoutSessionParams({ ...checkoutInput, schoolName });
      expect("line_items[0][price_data][product_data][description]" in params).toBe(false);
    }
  });

  it("puts the checkout identifiers on the charge for one-time payments", () => {
    const params = stripeCheckoutSessionParams(checkoutInput);
    expect(params.mode).toBe("payment");
    expect(params["payment_intent_data[metadata][courselit_checkout_id]"]).toBe("chk_test");
    expect(params["metadata[courselit_checkout_id]"]).toBe("chk_test");
  });

  it("puts them on the subscription for recurring plans", () => {
    const params = stripeCheckoutSessionParams({
      ...checkoutInput,
      paymentPlan: { ...checkoutInput.paymentPlan, kind: "installment", installmentCount: 3, billingInterval: "month" },
    });
    expect(params.mode).toBe("subscription");
    expect(params["line_items[0][price_data][recurring][interval]"]).toBe("month");
    expect(params["subscription_data[metadata][courselit_checkout_id]"]).toBe("chk_test");
    expect(params["subscription_data[metadata][courselit_installment_count]"]).toBe(3);
    expect("payment_intent_data[metadata][courselit_checkout_id]" in params).toBe(false);
  });
});

describe("installmentTerms", () => {
  const installments = (overrides: Record<string, unknown> = {}) => ({
    ...checkoutInput,
    currency: "USD",
    locale: "en",
    paymentPlan: {
      ...checkoutInput.paymentPlan,
      kind: "installment" as const,
      amountMinor: 700,
      installmentCount: 3,
      billingInterval: "month" as const,
    },
    ...overrides,
  });

  it("names the payments and their total on Stripe's page, changing nothing else", () => {
    const params = stripeCheckoutSessionParams(installments());
    expect(params["custom_text[submit][message]"]).toBe(
      "3 monthly payments of $7.00, $21.00 in total. Payments stop after the last one.",
    );
    expect(params["line_items[0][price_data][unit_amount]"]).toBe(700);
    expect(params["line_items[0][price_data][recurring][interval]"]).toBe("month");
  });

  it("takes a discount on the first payments off the total", () => {
    const discount = (payments: number, amountOffMinor = 200) =>
      installmentTerms(installments({ discount: { code: "A", amountOffMinor, payments } }));
    expect(discount(1)).toStartWith("3 monthly payments, $19.00 in total with your discount.");
    expect(discount(2)).toContain("$17.00 in total");
    // The first payment free.
    expect(discount(1, 700)).toContain("$14.00 in total");
  });

  it("follows the school's language and yearly payments", () => {
    expect(installmentTerms(installments({ locale: "fr", currency: "EUR" }))).toMatch(
      /^3 paiements mensuels de 7,00\s€, soit 21,00\s€ au total\./,
    );
    const yearly = installments();
    yearly.paymentPlan.billingInterval = "year" as never;
    expect(installmentTerms(yearly)).toStartWith("3 yearly payments of $7.00");
  });

  it("says nothing for plans that aren't paid in installments", () => {
    expect(installmentTerms(checkoutInput)).toBeNull();
    const subscription = installments();
    subscription.paymentPlan.kind = "subscription" as never;
    expect(installmentTerms(subscription)).toBeNull();
    expect("custom_text[submit][message]" in stripeCheckoutSessionParams(checkoutInput)).toBe(
      false,
    );
  });
});

describe.serial("Razorpay cancel at period end", () => {
  const provider = () =>
    paymentProviderFromSettings({
      provider: "razorpay",
      razorpay: { keyId: "rzp_test", keySecret: "rzp_secret" },
    })!;

  async function withRazorpay(
    reply: (method: string, url: string, body: Record<string, unknown>) => { status?: number; body: unknown },
    run: (calls: Array<{ method: string; url: string; body: Record<string, unknown> }>) => Promise<void>,
  ) {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input, init) => {
      const call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
      };
      calls.push(call);
      const { status = 200, body } = reply(call.method, call.url, call.body);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      await run(calls);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  it("cancels at the cycle end with one call when a cycle is running", async () => {
    await withRazorpay(
      () => ({ body: { id: "sub_test", status: "active", current_end: 1775347200 } }),
      async (calls) => {
        const result = await provider().cancelSubscription!("sub_test", { atPeriodEnd: true });
        expect(result).toEqual({ endsAt: new Date(1775347200 * 1000) });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.body).toEqual({ cancel_at_cycle_end: 1 });
      },
    );
  });

  it("still fails when a cycle-end cancel is refused outside a trial", async () => {
    await withRazorpay(
      (method) =>
        method === "GET"
          ? { body: { id: "sub_test", status: "active" } }
          : { status: 400, body: { error: { description: "refused" } } },
      async (calls) => {
        await expect(
          provider().cancelSubscription!("sub_test", { atPeriodEnd: true }),
        ).rejects.toThrow("razorpay_request_failed_400: refused");
        // Never falls back to an immediate cancel of a paid cycle.
        expect(calls.filter((call) => call.body.cancel_at_cycle_end === 0)).toHaveLength(0);
      },
    );
  });

  it("cancels immediately, with no end date, when no charge has happened yet", async () => {
    await withRazorpay(
      (method, _url, body) =>
        method === "GET"
          ? { body: { id: "sub_test", status: "authenticated", notes: { courselit_trial_days: "7" } } }
          : body.cancel_at_cycle_end
            ? { status: 400, body: { error: { description: "no billing cycle is going on" } } }
            : { body: { id: "sub_test", status: "cancelled" } },
      async (calls) => {
        const result = await provider().cancelSubscription!("sub_test", { atPeriodEnd: true });
        expect(result).toEqual({ endsAt: null });
        expect(calls.map((call) => [call.method, call.body.cancel_at_cycle_end])).toEqual([
          ["POST", 1],
          ["GET", undefined],
          ["POST", 0],
        ]);
      },
    );
  });

  it("keeps the refusal for a subscription awaiting its first charge without a trial", async () => {
    await withRazorpay(
      (method) =>
        method === "GET"
          ? { body: { id: "sub_test", status: "authenticated", notes: { courselit_checkout_id: "chk" } } }
          : { status: 400, body: { error: { description: "no billing cycle is going on" } } },
      async (calls) => {
        await expect(
          provider().cancelSubscription!("sub_test", { atPeriodEnd: true }),
        ).rejects.toThrow("no billing cycle is going on");
        expect(calls.filter((call) => call.body.cancel_at_cycle_end === 0)).toHaveLength(0);
      },
    );
  });

  it("reports the cancel's own error when the subscription can't be looked up", async () => {
    await withRazorpay(
      (method) =>
        method === "GET"
          ? { status: 503, body: { error: { description: "down" } } }
          : { status: 400, body: { error: { description: "refused" } } },
      async () => {
        await expect(
          provider().cancelSubscription!("sub_test", { atPeriodEnd: true }),
        ).rejects.toThrow("razorpay_request_failed_400: refused");
      },
    );
  });

  it("takes an immediate cancel as done when the subscription is already over", async () => {
    const refused = { status: 400, body: { error: { description: "not cancellable" } } };
    for (const [status, done] of [["cancelled", true], ["completed", true], ["active", false]] as const) {
      await withRazorpay(
        (method) => (method === "GET" ? { body: { id: "sub_test", status } } : refused),
        async () => {
          const cancelled = provider().cancelSubscription!("sub_test");
          if (done) expect(await cancelled).toEqual({ endsAt: null });
          else await expect(cancelled).rejects.toThrow("not cancellable");
        },
      );
    }
  });

  it("cancels immediately with one call when asked to", async () => {
    await withRazorpay(
      () => ({ body: { id: "sub_test", status: "cancelled" } }),
      async (calls) => {
        expect(await provider().cancelSubscription!("sub_test")).toEqual({ endsAt: null });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.body).toEqual({ cancel_at_cycle_end: 0 });
      },
    );
  });
});

describe.serial("Razorpay trial checkout", () => {
  it("hands the trial marker to Checkout.js only for trial subscriptions", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input) =>
        new Response(
          JSON.stringify(String(input).endsWith("/plans") ? { id: "plan_test" } : { id: "sub_test" }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch;
      const provider = paymentProviderFromSettings({
        provider: "razorpay",
        razorpay: { keyId: "rzp_test", keySecret: "rzp_secret" },
      })!;
      const subscription = {
        ...checkoutInput,
        paymentPlan: { ...checkoutInput.paymentPlan, kind: "subscription" as const, billingInterval: "month" as const },
      };
      const trial = await provider.createCheckout({
        ...subscription,
        trial: { days: 7, requirePaymentMethod: true },
      });
      expect(trial.checkoutData?.notes).toEqual({
        ...checkoutInput.metadata,
        courselit_trial_days: "7",
      });
      const plain = await provider.createCheckout(subscription);
      expect(plain.checkoutData?.notes).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Stripe trial checkout completion", () => {
  it("ignores the $0 trial start but counts a charged completion", async () => {
    const fixtures = (
      await import("./payment-adapter-fixtures/stripe.json", { with: { type: "json" } })
    ).default as Record<string, unknown>;
    const provider = paymentProviderFromSettings({
      provider: "stripe",
      stripe: { secretKey: "sk_test" },
    })!;
    expect(
      provider.parseWebhook(JSON.stringify(fixtures.trialCheckoutCompleted), {})
        .eventType,
    ).toBe("payment.ignored");
    const charged = provider.parseWebhook(
      JSON.stringify(fixtures.trialCheckoutCharged),
      {},
    );
    expect(charged.eventType).toBe("payment.succeeded");
    expect(charged.data.amount).toBe(2500);
  });
});

describe.serial("Stripe immediate cancel", () => {
  const settings = { provider: "stripe" as const, stripe: { secretKey: "sk_test_x" } };

  async function cancelWith(lookup: Response) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input, init) =>
      init?.method === "DELETE"
        ? new Response("{}", { status: 404 })
        : lookup) as typeof fetch;
    try {
      return await paymentProviderFromSettings(settings)!.cancelSubscription!("sub_test");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  it("is done when Stripe says the subscription was cancelled before", async () => {
    expect(await cancelWith(Response.json({ status: "canceled" }))).toEqual({ endsAt: null });
  });

  it("fails for one that still runs or that this account doesn't have", async () => {
    await expect(cancelWith(Response.json({ status: "active" }))).rejects.toThrow("404");
    await expect(cancelWith(new Response("{}", { status: 404 }))).rejects.toThrow("404");
  });
});
