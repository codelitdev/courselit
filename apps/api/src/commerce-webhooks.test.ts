// Regression tests for school payments: production-shaped provider webhook
// sequences replayed through the real provider classes (real signature
// verification and event mapping) against product and community checkouts,
// plus learner and creator subscription cancellation.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { type PaymentProvider, paymentProviderFromSettings } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const NOW = new Date("2026-03-05T00:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const PERIOD_END = new Date("2026-04-05T00:00:00.000Z");
const PERIOD_END_SECONDS = Math.floor(PERIOD_END.getTime() / 1000);

const STRIPE_WEBHOOK_SECRET = "whsec_courselit_test";
const RAZORPAY_WEBHOOK_SECRET = "razorpay_courselit_test";

type ProviderName = "stripe" | "razorpay";

function realProvider(name: ProviderName): PaymentProvider {
  const provider =
    name === "stripe"
      ? paymentProviderFromSettings({
          provider: "stripe",
          stripe: {
            secretKey: "sk_test_courselit",
            webhookSecret: STRIPE_WEBHOOK_SECRET,
          },
        })
      : paymentProviderFromSettings({
          provider: "razorpay",
          razorpay: {
            keyId: "rzp_test_key",
            keySecret: "rzp_test_secret",
            webhookSecret: RAZORPAY_WEBHOOK_SECRET,
          },
        });
  if (!provider) throw new Error("provider_missing");
  return provider;
}

// ---------------------------------------------------------------------------
// Outbound provider API stub. Only provider hosts are intercepted.
// ---------------------------------------------------------------------------

type ProviderCall = { method: string; url: string; body: string };
let calls: ProviderCall[] = [];
let failSubscriptionCalls = false;
/** What the provider answers for a subscription, instead of an active one. */
let subscriptionStatus: string | null = null;
let refuseCheckouts = false;
/** Subscriptions the provider has ended; it reports the others as active. */
const endedSubscriptions = new Set<string>();
/** What Stripe last said about each subscription in an event; asking it says the same. */
const reportedStatuses = new Map<string, string>();
const originalFetch = globalThis.fetch;

function providerResponse(method: string, url: string): unknown {
  const n = calls.length;
  if (url === "https://api.stripe.com/v1/checkout/sessions") {
    return { id: `cs_test_${n}`, url: `https://checkout.stripe.test/cs_test_${n}` };
  }
  if (url.startsWith("https://api.stripe.com/v1/invoice_payments?")) {
    // Invoice `in_x` was paid by payment intent `pi_x`.
    const invoice = new URL(url).searchParams.get("invoice") ?? "";
    return {
      object: "list",
      data: [
        {
          object: "invoice_payment",
          invoice,
          status: "paid",
          payment: { type: "payment_intent", payment_intent: invoice.replace(/^in_/, "pi_") },
        },
      ],
    };
  }
  if (url.startsWith("https://api.stripe.com/v1/subscriptions/")) {
    const id = decodeURIComponent(url.split("/").pop()!);
    if (method === "POST") {
      return {
        id,
        object: "subscription",
        status: "active",
        cancel_at_period_end: true,
        cancel_at: PERIOD_END_SECONDS,
        current_period_end: PERIOD_END_SECONDS,
      };
    }
    return {
      id,
      object: "subscription",
      status:
        method === "DELETE" || endedSubscriptions.has(id)
          ? "canceled"
          : (subscriptionStatus ?? reportedStatuses.get(id) ?? "active"),
    };
  }
  if (url === "https://api.razorpay.com/v1/orders") return { id: `order_rzp_${n}` };
  if (url === "https://api.razorpay.com/v1/plans") return { id: `plan_rzp_${n}` };
  if (url === "https://api.razorpay.com/v1/subscriptions")
    return { id: `sub_rzp_${n}` };
  if (url.startsWith("https://api.razorpay.com/v1/subscriptions/")) {
    const id = url.split("/")[5]!;
    return {
      id,
      status: endedSubscriptions.has(id) ? "cancelled" : "active",
      current_end: PERIOD_END_SECONDS,
    };
  }
  return null;
}

beforeEach(() => {
  reportedStatuses.clear();
  calls = [];
  failSubscriptionCalls = false;
  subscriptionStatus = null;
  refuseCheckouts = false;
  endedSubscriptions.clear();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (
      !url.startsWith("https://api.stripe.com/") &&
      !url.startsWith("https://api.razorpay.com/")
    ) {
      return originalFetch(input, init);
    }
    calls.push({ method, url, body: typeof init?.body === "string" ? init.body : "" });
    if (failSubscriptionCalls && url.includes("/subscriptions/")) {
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
    }
    if (refuseCheckouts && url === "https://api.stripe.com/v1/checkout/sessions") {
      return new Response(
        JSON.stringify({ error: { message: "Invalid API Key provided" } }),
        { status: 401 },
      );
    }
    return new Response(JSON.stringify(providerResponse(method, url) ?? {}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function subscriptionCancelCalls() {
  return calls.filter(
    (call) =>
      (call.url.includes("/v1/subscriptions/") &&
        (call.method === "DELETE" || call.method === "POST")) ||
      call.url.endsWith("/cancel"),
  );
}

// ---------------------------------------------------------------------------
// Signed webhook delivery.
// ---------------------------------------------------------------------------

function hmac(secret: string, value: string) {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

let eventSequence = 0;

function signed(provider: ProviderName, event: unknown, eventId?: string) {
  const rawBody = JSON.stringify(event);
  if (provider === "stripe") {
    return {
      rawBody,
      headers: {
        "stripe-signature": `t=${NOW_SECONDS},v1=${hmac(STRIPE_WEBHOOK_SECRET, `${NOW_SECONDS}.${rawBody}`)}`,
      },
    };
  }
  return {
    rawBody,
    headers: {
      "x-razorpay-event-id": eventId ?? `evt_rzp_${++eventSequence}`,
      "x-razorpay-signature": hmac(RAZORPAY_WEBHOOK_SECRET, rawBody),
    },
  };
}

function stripeEvent(type: string, object: Record<string, unknown>, id?: string) {
  return {
    id: id ?? `evt_${++eventSequence}`,
    object: "event",
    api_version: "2024-06-20",
    created: NOW_SECONDS,
    type,
    data: { object },
  };
}

// ---------------------------------------------------------------------------
// World setup.
// ---------------------------------------------------------------------------

type Env = Awaited<ReturnType<typeof setup>>;

async function setup(providerName: ProviderName) {
  const clock = freezeRuntimeClock(NOW);
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: realProvider(providerName),
  });
  const world = await seedWorld(runtime, clock);
  const admin = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };

  async function deliver(event: unknown, eventId?: string) {
    const { rawBody, headers } = signed(providerName, event, eventId);
    return dispatch(runtime, {
      method: "POST",
      path: `/v1/storefront/webhooks/${providerName}`,
      headers,
      rawBody,
    });
  }

  async function signUp(email: string) {
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email,
      },
    });
    expect(response.status).toBe(201);
    const cookie = (response.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!;
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    return {
      headers: { cookie, "x-school-id": world.schoolA.publicId },
      account: account!,
    };
  }

  return { clock, runtime, world, admin, deliver, signUp, providerName };
}

const PLANS = {
  one_time: { name: "Lifetime", type: "onetime", oneTimeAmount: 25 },
  subscription: {
    name: "Monthly",
    type: "subscription",
    subscriptionMonthlyAmount: 10,
    billingInterval: "month",
  },
  installment: {
    name: "Three payments",
    type: "emi",
    emiAmount: 30,
    emiTotalInstallments: 3,
  },
} as const;

const AMOUNTS = { one_time: 2500, subscription: 1000, installment: 3000 } as const;

type PlanKind = keyof typeof PLANS;

/** Metadata the provider was asked to attach to the checkout. */
function checkoutMetadata(env: Env): Record<string, string> {
  const call = [...calls]
    .reverse()
    .find(
      (candidate) =>
        candidate.url.endsWith("/checkout/sessions") ||
        candidate.url.endsWith("/checkouts") ||
        candidate.url.endsWith("/orders") ||
        candidate.url.endsWith("/v1/subscriptions"),
    );
  if (!call) throw new Error("no_checkout_call");
  if (env.providerName === "stripe") {
    const form = new URLSearchParams(call.body);
    const result: Record<string, string> = {};
    for (const [key, value] of form) {
      const match = /^metadata\[(.+)\]$/.exec(key);
      if (match) result[match[1]!] = value;
    }
    return result;
  }
  const body = JSON.parse(call.body) as {
    notes?: Record<string, string>;
    data?: { attributes: { checkout_data: { custom: Record<string, string> } } };
  };
  return body.notes ?? body.data!.attributes.checkout_data.custom;
}

async function buyProduct(env: Env, kind: PlanKind, email = `${kind}@example.com`) {
  const product = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: env.admin,
    body: { title: `Course ${kind}` },
  });
  const productId = (product.body as { id: string }).id;
  const plan = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: env.admin,
    body: PLANS[kind],
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  await ensureLiveLesson(env.runtime, productId);
  await dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: env.admin,
    body: { status: "published" },
  });
  const learner = await env.signUp(email);
  const checkout = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/learner/checkout",
    headers: { ...learner.headers, "idempotency-key": `buy-${email}` },
    body: { planId, returnUrl: "http://localhost:3000/checkout/complete" },
  });
  expect(checkout.status).toBe(201);
  const body = checkout.body as {
    id: string;
    checkoutData: { subscriptionId?: string; orderId?: string } | null;
  };
  return {
    productId,
    planId,
    learner,
    checkoutId: body.id,
    razorpayId: body.checkoutData?.subscriptionId ?? body.checkoutData?.orderId ?? null,
    metadata: checkoutMetadata(env),
  };
}

async function joinCommunity(
  env: Env,
  kind: PlanKind,
  email = `community-${kind}@example.com`,
) {
  const [community] = await env.runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, env.world.schoolA.id));
  await env.runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const plan = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/communities/${community!.publicId}/plans`,
    headers: env.admin,
    body: PLANS[kind],
  });
  expect(plan.status).toBe(201);
  const learner = await env.signUp(email);
  const checkout = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${community!.publicId}/checkout`,
    headers: { ...learner.headers, "idempotency-key": `join-${email}` },
    body: {
      planId: (plan.body as { id: string }).id,
      returnUrl: "http://localhost:3000/community/checkout/complete",
    },
  });
  expect(checkout.status).toBe(201);
  return {
    communityId: community!.publicId,
    learner,
    checkoutId: (checkout.body as { id: string }).id,
    metadata: checkoutMetadata(env),
  };
}

async function productState(env: Env, productId: string) {
  const payments = await env.runtime.db.select().from(schema.storefrontPayments);
  const invoices = await env.runtime.db.select().from(schema.storefrontInvoices);
  const memberships = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, productId),
      ),
    );
  const subscriptions = await env.runtime.db
    .select()
    .from(schema.storefrontSubscriptions);
  return {
    payments,
    paidInvoices: invoices.filter((invoice) => invoice.status === "paid"),
    invoices,
    membership: memberships[0],
    subscription: subscriptions[0],
    subscriptions,
  };
}

async function communityState(
  env: Env,
  join: { communityId: string; learner: { account: { id: string } } },
) {
  const payments = await env.runtime.db.select().from(schema.communityPayments);
  const invoices = await env.runtime.db.select().from(schema.communityInvoices);
  const memberships = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, join.communityId),
        eq(schema.learnerMemberships.schoolAccountId, join.learner.account.id),
      ),
    );
  const subscriptions = await env.runtime.db
    .select()
    .from(schema.communitySubscriptions);
  return {
    payments,
    paidInvoices: invoices.filter((invoice) => invoice.status === "paid"),
    invoices,
    membership: memberships[0],
    subscription: subscriptions[0],
  };
}

function expectProcessed(response: { status: number; body?: unknown }) {
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ received: true });
}

// ---------------------------------------------------------------------------
// Stripe event builders (shapes per the Stripe API reference).
// ---------------------------------------------------------------------------

function stripeSession(
  metadata: Record<string, string>,
  amount: number,
  recurring: { subscription: string; invoice: string } | null,
  paymentIntent = "pi_one_time",
) {
  return {
    id: `cs_test_${amount}`,
    object: "checkout.session",
    mode: recurring ? "subscription" : "payment",
    status: "complete",
    payment_status: "paid",
    amount_total: amount,
    currency: "usd",
    customer: "cus_1",
    payment_intent: recurring ? null : paymentIntent,
    subscription: recurring?.subscription ?? null,
    invoice: recurring?.invoice ?? null,
    metadata,
  };
}

function stripeInvoice(
  metadata: Record<string, string>,
  input: {
    id: string;
    paymentIntent: string;
    subscription: string;
    amount: number;
    reason: "subscription_create" | "subscription_cycle";
    basil?: boolean;
  },
) {
  const subscriptionDetails = { metadata };
  return {
    id: input.id,
    object: "invoice",
    billing_reason: input.reason,
    status: "paid",
    paid: true,
    amount_due: input.amount,
    amount_paid: input.amount,
    currency: "usd",
    customer: "cus_1",
    period_start: NOW_SECONDS,
    period_end: PERIOD_END_SECONDS,
    ...(input.basil
      ? {
          // API 2025-03-31+: subscription and payment intent moved.
          parent: {
            type: "subscription_details",
            subscription_details: { metadata, subscription: input.subscription },
          },
        }
      : {
          payment_intent: input.paymentIntent,
          subscription: input.subscription,
          subscription_details: subscriptionDetails,
        }),
    metadata: {},
  };
}

function stripeCharge(input: {
  paymentIntent: string;
  invoice: string | null;
  amount: number;
}) {
  return {
    id: `ch_${input.paymentIntent}`,
    object: "charge",
    amount: input.amount,
    amount_refunded: input.amount,
    refunded: true,
    currency: "usd",
    payment_intent: input.paymentIntent,
    invoice: input.invoice,
    metadata: {},
  };
}

function stripeSubscription(
  metadata: Record<string, string>,
  id: string,
  status: string,
  extra: Record<string, unknown> = {},
) {
  reportedStatuses.set(id, status);
  return {
    id,
    object: "subscription",
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    current_period_end: PERIOD_END_SECONDS,
    metadata,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.serial("payment webhooks: Stripe products", () => {
  it("records a one-time purchase once and creates sessions without promo codes", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time");
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get("allow_promotion_codes")).toBeNull();
    expect(form.get("mode")).toBe("payment");
    expect(form.get("payment_intent_data[metadata][courselit_checkout_id]")).toBe(
      sale.checkoutId,
    );

    const completed = stripeEvent(
      "checkout.session.completed",
      stripeSession(sale.metadata, AMOUNTS.one_time, null, "pi_once"),
    );
    expectProcessed(await env.deliver(completed));
    expect(await env.deliver(completed)).toMatchObject({
      status: 200,
      body: { duplicate: true },
    });
    // The same payment reported again under a new event id.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "checkout.session.async_payment_succeeded",
          stripeSession(sale.metadata, AMOUNTS.one_time, null, "pi_once"),
        ),
      ),
    );
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(1);
    expect(state.paidInvoices).toHaveLength(1);
    expect(state.membership?.status).toBe("active");
    const purchases = await env.runtime.db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.type, "purchased"));
    expect(purchases).toHaveLength(1);

    // Refunds of a one-time Stripe payment arrive as the payment intent.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "charge.refunded",
          stripeCharge({
            paymentIntent: "pi_once",
            invoice: null,
            amount: AMOUNTS.one_time,
          }),
        ),
      ),
    );
    const refunded = await productState(env, sale.productId);
    expect(refunded.payments[0]?.status).toBe("refunded");
    expect(refunded.invoices[0]?.status).toBe("refunded");
    expect(refunded.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("rejects a payment whose amount differs from the checkout", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    const response = await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription - 100, {
          subscription: "sub_discounted",
          invoice: "in_discounted",
        }),
      ),
    );
    expect(response.status).toBe(400);
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(0);
    expect(state.membership?.status).toBe("pending");
    await env.runtime.close();
  });

  it("acknowledges events that aren't about a CourseLit purchase", async () => {
    // The school's Stripe account may serve other apps; failing their events
    // would make Stripe retry them for days and then disable the endpoint.
    const env = await setup("stripe");
    const unrelated = await env.deliver(
      stripeEvent("charge.refunded", {
        ...stripeCharge({ paymentIntent: "pi_elsewhere", invoice: null, amount: 1234 }),
      }),
    );
    expect(unrelated).toMatchObject({ status: 200, body: { status: "ignored" } });
    await env.runtime.close();
  });

  it("retries a dispute that arrives before its payment is recorded (#1209)", async () => {
    // Stripe can open a dispute the moment the charge succeeds. The dispute
    // carries no CourseLit metadata, only the payment intent, which isn't
    // recorded until the checkout completes.
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time");
    const dispute = stripeEvent("charge.dispute.created", {
      id: "du_early",
      object: "dispute",
      charge: "ch_early",
      payment_intent: "pi_disputed",
      amount: AMOUNTS.one_time,
      currency: "usd",
      metadata: {},
    });
    const early = await env.deliver(dispute);
    expect(early.status).toBe(409);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "checkout.session.completed",
          stripeSession(sale.metadata, AMOUNTS.one_time, null, "pi_disputed"),
        ),
      ),
    );
    expect((await productState(env, sale.productId)).membership?.status).toBe("active");
    // Stripe's retry finds the payment and ends the access.
    expectProcessed(await env.deliver(dispute));
    const state = await productState(env, sale.productId);
    expect(state.payments[0]?.status).toBe("disputed");
    expect(state.membership?.status).toBe("expired");

    // An old dispute about a payment CourseLit never saw is acknowledged.
    const stale = await env.deliver({
      ...stripeEvent("charge.dispute.created", {
        id: "du_elsewhere",
        object: "dispute",
        payment_intent: "pi_elsewhere",
        metadata: {},
      }),
      created: NOW_SECONDS - 2 * 24 * 60 * 60,
    });
    expect(stale).toMatchObject({ status: 200, body: { status: "ignored" } });
    await env.runtime.close();
  });

  it("ignores trial events for a checkout that didn't offer a trial", async () => {
    // A trial start must not be taken for an active, paid subscription, nor
    // its $0 checkout for a payment (trials: commerce-trials.test.ts).
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    const metadata = { ...sale.metadata, courselit_trial_days: "7" };
    const started = await env.deliver(
      stripeEvent(
        "customer.subscription.created",
        stripeSubscription(metadata, "sub_trial", "trialing", {
          trial_end: PERIOD_END_SECONDS,
          default_payment_method: "pm_trial",
        }),
      ),
    );
    expect(started).toMatchObject({ status: 200, body: { status: "ignored" } });
    const completed = await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(metadata, 0, { subscription: "sub_trial", invoice: "in_trial" }),
      ),
    );
    expect(completed).toMatchObject({ status: 200, body: { status: "ignored" } });
    const state = await productState(env, sale.productId);
    expect(state.subscriptions).toHaveLength(0);
    expect(state.payments).toHaveLength(0);
    expect(state.paidInvoices).toHaveLength(0);
    expect(state.membership?.status).not.toBe("active");
    await env.runtime.close();
  });

  it("ignores events signed for another school that point at this school's records", async () => {
    // Every school owner sets their own webhook secret, so a signed event only
    // proves it came from the school it names. That school must not reach
    // checkouts or payments that belong to another school.
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time");
    const otherSchool = { courselit_school_id: env.world.schoolB.publicId };

    const forged = await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession({ ...sale.metadata, ...otherSchool }, AMOUNTS.one_time, null, "pi_forged"),
      ),
    );
    expect(forged).toMatchObject({ status: 200, body: { status: "ignored" } });
    let state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(0);
    expect(state.membership?.status).toBe("pending");

    expectProcessed(
      await env.deliver(
        stripeEvent(
          "checkout.session.completed",
          stripeSession(sale.metadata, AMOUNTS.one_time, null, "pi_real"),
        ),
      ),
    );
    const refund = await env.deliver(
      stripeEvent("charge.refunded", {
        ...stripeCharge({ paymentIntent: "pi_real", invoice: null, amount: AMOUNTS.one_time }),
        metadata: otherSchool,
      }),
    );
    expect(refund).toMatchObject({ status: 200, body: { status: "ignored" } });
    state = await productState(env, sale.productId);
    expect(state.payments[0]?.status).toBe("succeeded");
    expect(state.membership?.status).toBe("active");
    await env.runtime.close();
  });

  for (const order of ["session first", "invoice first"] as const) {
    it(`counts the first subscription charge once (${order}) and records renewals`, async () => {
      const env = await setup("stripe");
      const sale = await buyProduct(env, "subscription");
      const form = new URLSearchParams(calls[0]!.body);
      expect(form.get("mode")).toBe("subscription");
      expect(form.get("allow_promotion_codes")).toBeNull();
      expect(form.get("subscription_data[metadata][courselit_checkout_id]")).toBe(
        sale.checkoutId,
      );
      expect(form.get("subscription_data[metadata][courselit_school_id]")).toBe(
        env.world.schoolA.publicId,
      );

      const session = stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription, {
          subscription: "sub_1",
          invoice: "in_1",
        }),
      );
      const firstInvoice = stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: "in_1",
          paymentIntent: "pi_1",
          subscription: "sub_1",
          amount: AMOUNTS.subscription,
          reason: "subscription_create",
        }),
      );
      for (const event of order === "session first"
        ? [session, firstInvoice]
        : [firstInvoice, session]) {
        expectProcessed(await env.deliver(event));
      }
      let state = await productState(env, sale.productId);
      expect(state.payments).toHaveLength(1);
      expect(state.paidInvoices).toHaveLength(1);
      expect(state.paidInvoices[0]?.providerInvoiceId).toBe("in_1");
      expect(state.membership).toMatchObject({
        status: "active",
        subscriptionId: "sub_1",
      });

      // Renewal: found through the subscription's metadata.
      expectProcessed(
        await env.deliver(
          stripeEvent(
            "invoice.paid",
            stripeInvoice(sale.metadata, {
              id: "in_2",
              paymentIntent: "pi_2",
              subscription: "sub_1",
              amount: AMOUNTS.subscription,
              reason: "subscription_cycle",
            }),
          ),
        ),
      );
      // Renewal on API 2025-03-31+ (metadata under `parent`).
      expectProcessed(
        await env.deliver(
          stripeEvent(
            "invoice.paid",
            stripeInvoice(sale.metadata, {
              id: "in_3",
              paymentIntent: "pi_3",
              subscription: "sub_1",
              amount: AMOUNTS.subscription,
              reason: "subscription_cycle",
              basil: true,
            }),
          ),
        ),
      );
      state = await productState(env, sale.productId);
      expect(state.payments).toHaveLength(3);
      expect(state.paidInvoices).toHaveLength(3);
      expect(state.subscriptions).toHaveLength(1);
      await env.runtime.close();
    });
  }

  it("refunds the first subscription charge found through its invoice", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "checkout.session.completed",
          stripeSession(sale.metadata, AMOUNTS.subscription, {
            subscription: "sub_r",
            invoice: "in_r1",
          }),
        ),
      ),
    );
    const refund = stripeEvent(
      "charge.refunded",
      stripeCharge({
        paymentIntent: "pi_r1",
        invoice: "in_r1",
        amount: AMOUNTS.subscription,
      }),
    );
    expectProcessed(await env.deliver(refund));
    const state = await productState(env, sale.productId);
    expect(state.payments[0]?.status).toBe("refunded");
    expect(state.invoices[0]?.status).toBe("refunded");
    expect(state.membership?.status).toBe("expired");
    expect(state.subscription?.status).toBe("cancelled");
    // The refund stops the subscription at the provider exactly once.
    expect(
      subscriptionCancelCalls().map((call) => `${call.method} ${call.url}`),
    ).toEqual(["DELETE https://api.stripe.com/v1/subscriptions/sub_r"]);
    // The provider then reports the deletion; nothing else changes.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(sale.metadata, "sub_r", "canceled"),
        ),
      ),
    );
    expect(subscriptionCancelCalls()).toHaveLength(1);
    await env.runtime.close();
  });

  it("refunds the first subscription charge on API 2025-03-31, where the charge names no invoice", async () => {
    // From API version 2025-03-31 a charge no longer links to its invoice and
    // carries no metadata: only the payment intent ties the refund to the
    // first payment, which the checkout session reported without one.
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "checkout.session.completed",
          stripeSession(sale.metadata, AMOUNTS.subscription, {
            subscription: "sub_basil",
            invoice: "in_basil1",
          }),
        ),
      ),
    );
    expect(calls.map((call) => call.url)).toContain(
      "https://api.stripe.com/v1/invoice_payments?invoice=in_basil1&limit=10",
    );
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "charge.refunded",
          stripeCharge({ paymentIntent: "pi_basil1", invoice: null, amount: AMOUNTS.subscription }),
        ),
      ),
    );
    const state = await productState(env, sale.productId);
    expect(state.payments[0]?.status).toBe("refunded");
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("refunds a renewal charge and records partial refunds", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription, {
          subscription: "sub_rr",
          invoice: "in_rr1",
        }),
      ),
    );
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: "in_rr2",
          paymentIntent: "pi_rr2",
          subscription: "sub_rr",
          amount: AMOUNTS.subscription,
          reason: "subscription_cycle",
        }),
      ),
    );
    expectProcessed(
      await env.deliver(
        stripeEvent("charge.refunded", {
          ...stripeCharge({ paymentIntent: "pi_rr2", invoice: "in_rr2", amount: 1000 }),
          amount_refunded: 200,
          refunded: false,
        }),
      ),
    );
    let partial = await productState(env, sale.productId);
    expect(partial.membership?.status).toBe("active");
    expect(
      partial.payments.find((payment) => payment.providerPaymentId === "pi_rr2"),
    ).toMatchObject({ status: "succeeded", refundedAmountMinor: 200 });
    // An older event arriving late never lowers the refunded total.
    expectProcessed(
      await env.deliver({
        ...stripeEvent("charge.refunded", {
          ...stripeCharge({ paymentIntent: "pi_rr2", invoice: "in_rr2", amount: 1000 }),
          amount_refunded: 100,
          refunded: false,
        }),
        id: "evt_partial_late",
      }),
    );
    partial = await productState(env, sale.productId);
    expect(
      partial.payments.find((payment) => payment.providerPaymentId === "pi_rr2")
        ?.refundedAmountMinor,
    ).toBe(200);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "charge.refunded",
          stripeCharge({ paymentIntent: "pi_rr2", invoice: "in_rr2", amount: 1000 }),
        ),
      ),
    );
    const state = await productState(env, sale.productId);
    const renewal = state.payments.find(
      (payment) => payment.providerPaymentId === "pi_rr2",
    );
    expect(renewal?.status).toBe("refunded");
    expect(renewal?.refundedAmountMinor).toBe(AMOUNTS.subscription);
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("charges an installment plan exactly three times and keeps access afterwards", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "installment");
    expect(
      new URLSearchParams(calls[0]!.body).get(
        "subscription_data[metadata][courselit_installment_count]",
      ),
    ).toBe("3");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.installment, {
          subscription: "sub_emi",
          invoice: "in_e1",
        }),
      ),
    );
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: "in_e1",
          paymentIntent: "pi_e1",
          subscription: "sub_emi",
          amount: AMOUNTS.installment,
          reason: "subscription_create",
        }),
      ),
    );
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: "in_e2",
          paymentIntent: "pi_e2",
          subscription: "sub_emi",
          amount: AMOUNTS.installment,
          reason: "subscription_cycle",
        }),
      ),
    );
    expect((await productState(env, sale.productId)).paidInvoices).toHaveLength(2);
    expect(subscriptionCancelCalls()).toHaveLength(0);
    const third = stripeEvent(
      "invoice.paid",
      stripeInvoice(sale.metadata, {
        id: "in_e3",
        paymentIntent: "pi_e3",
        subscription: "sub_emi",
        amount: AMOUNTS.installment,
        reason: "subscription_cycle",
      }),
    );
    expectProcessed(await env.deliver(third));
    // Same charge through `invoice.payment_succeeded`-style redelivery.
    expectProcessed(await env.deliver({ ...third, id: "evt_third_again" }));
    expect(
      subscriptionCancelCalls().map((call) => `${call.method} ${call.url}`),
    ).toEqual(["DELETE https://api.stripe.com/v1/subscriptions/sub_emi"]);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(sale.metadata, "sub_emi", "canceled"),
        ),
      ),
    );
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(3);
    expect(state.paidInvoices).toHaveLength(3);
    expect(state.membership?.status).toBe("active");
    const listed = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/products",
      headers: sale.learner.headers,
    });
    expect((listed.body as { items: unknown[] }).items[0]).toMatchObject({
      subscription: {
        planKind: "installment",
        status: "completed",
        installmentCount: 3,
        installmentsPaid: 3,
        learnerCanCancel: false,
      },
    });
    await env.runtime.close();
  });

  it("leaves the subscription theirs when staff give a learner access", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription, {
          subscription: "sub_grant",
          invoice: "in_grant1",
        }),
      ),
    );
    const [account] = await env.runtime.db
      .select({ email: schema.schoolAccounts.email })
      .from(schema.schoolAccounts)
      .where(
        eq(
          schema.schoolAccounts.id,
          (await productState(env, sale.productId)).membership!.schoolAccountId,
        ),
      );
    const grant = () =>
      dispatch(env.runtime, {
        method: "POST",
        path: "/v1/memberships",
        headers: env.admin,
        body: { productId: sale.productId, email: account!.email },
      });
    const billing = async () => {
      const { membership, subscription } = await productState(env, sale.productId);
      return {
        plan: membership?.paymentPlanId,
        session: membership?.sessionId,
        linked: membership?.subscriptionId,
        subscription: subscription?.status,
      };
    };
    // Paying normally: nothing changes.
    const paying = await billing();
    expect((await grant()).status).toBe(201);
    expect(await billing()).toEqual(paying);

    // A failed renewal the provider keeps retrying: access, same billing.
    await env.deliver(
      stripeEvent(
        "customer.subscription.updated",
        stripeSubscription(sale.metadata, "sub_grant", "past_due"),
      ),
    );
    expect((await grant()).status).toBe(201);
    const state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("active");
    expect(await billing()).toEqual({ ...paying, subscription: "past_due" });
    expect(subscriptionCancelCalls()).toEqual([]);
    const again = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...sale.learner.headers, "idempotency-key": "buy-again-granted" },
      body: { planId: sale.planId, returnUrl: "http://localhost:3000/checkout/complete" },
    });
    expect(again).toMatchObject({
      status: 409,
      body: { details: { reason: "subscription_past_due" } },
    });

    // Once it is over, a grant is free access that belongs to no subscription.
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(sale.metadata, "sub_grant", "canceled"),
      ),
    );
    expect((await productState(env, sale.productId)).membership?.status).toBe("expired");
    expect((await grant()).status).toBe(201);
    expect((await productState(env, sale.productId)).membership).toMatchObject({
      status: "active",
      paymentPlanId: null,
      sessionId: null,
      subscriptionId: null,
    });
    await env.runtime.close();
  });

  it("revokes on past_due and deleted subscriptions", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription, {
          subscription: "sub_pd",
          invoice: "in_pd1",
        }),
      ),
    );
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(sale.metadata, "sub_pd", "past_due"),
        ),
      ),
    );
    let state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("past_due");
    expect(state.membership?.status).toBe("payment_failed");

    // Buying again would start a second subscription beside the one Stripe
    // keeps retrying (#1210).
    const again = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...sale.learner.headers, "idempotency-key": "buy-again-past-due" },
      body: { planId: sale.planId, returnUrl: "http://localhost:3000/checkout/complete" },
    });
    expect(again).toMatchObject({
      status: 409,
      body: { details: { reason: "subscription_past_due" } },
    });

    // The retried invoice succeeds: access comes back.
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: "in_pd2",
          paymentIntent: "pi_pd2",
          subscription: "sub_pd",
          amount: AMOUNTS.subscription,
          reason: "subscription_cycle",
        }),
      ),
    );
    await env.deliver(
      stripeEvent(
        "customer.subscription.updated",
        stripeSubscription(sale.metadata, "sub_pd", "active"),
      ),
    );
    state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("active");
    expect(state.subscription?.status).toBe("active");

    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(sale.metadata, "sub_pd", "canceled"),
        ),
      ),
    );
    state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("cancelled");
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });
});

describe.serial("payment webhooks: payments after a subscription ended", () => {
  const renewal = (metadata: Record<string, string>, subscription: string, n: number) =>
    stripeEvent(
      "invoice.paid",
      stripeInvoice(metadata, {
        id: `in_end${n}`,
        paymentIntent: `pi_end${n}`,
        subscription,
        amount: AMOUNTS.subscription,
        reason: "subscription_cycle",
      }),
    );

  it("records a late product payment without giving access back", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(sale.metadata, AMOUNTS.subscription, {
          subscription: "sub_end",
          invoice: "in_end1",
        }),
      ),
    );
    endedSubscriptions.add("sub_end");
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(sale.metadata, "sub_end", "canceled"),
      ),
    );
    // While Stripe can't say how the subscription stands, the event waits.
    const late = renewal(sale.metadata, "sub_end", 2);
    failSubscriptionCalls = true;
    expect((await env.deliver(late)).status).toBe(400);
    failSubscriptionCalls = false;
    expectProcessed(await env.deliver(late));
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(2);
    expect(state.paidInvoices).toHaveLength(2);
    expect(
      state.payments.every((row) => row.membershipId === state.membership!.id),
    ).toBe(true);
    expect(state.subscription?.status).toBe("cancelled");
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("records a late community payment without giving access back", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "subscription");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(join.metadata, AMOUNTS.subscription, {
          subscription: "sub_end",
          invoice: "in_end1",
        }),
      ),
    );
    expect((await communityState(env, join)).membership?.status).toBe("active");
    endedSubscriptions.add("sub_end");
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(join.metadata, "sub_end", "canceled"),
      ),
    );
    expectProcessed(await env.deliver(renewal(join.metadata, "sub_end", 2)));
    const state = await communityState(env, join);
    expect(state.payments).toHaveLength(2);
    expect(
      state.payments.every((row) => row.membershipId === state.membership!.id),
    ).toBe(true);
    expect(state.subscription?.status).toBe("cancelled");
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("gives access back when Razorpay resumes a halted subscription", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "subscription");
    const event = (name: string, paymentId: string | null, status: string) => ({
      entity: "event",
      event: name,
      payload: {
        subscription: {
          entity: {
            id: sale.razorpayId,
            entity: "subscription",
            status,
            current_end: PERIOD_END_SECONDS,
            notes: sale.metadata,
          },
        },
        ...(paymentId
          ? {
              payment: {
                entity: {
                  id: paymentId,
                  amount: AMOUNTS.subscription,
                  currency: "USD",
                  status: "captured",
                  invoice_id: `inv_${paymentId}`,
                },
              },
            }
          : {}),
      },
    });
    expectProcessed(
      await env.deliver(event("subscription.charged", "pay_h1", "active")),
    );
    expectProcessed(await env.deliver(event("subscription.halted", null, "halted")));
    let state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("cancelled");
    expect(state.membership?.status).toBe("expired");

    // The learner fixed their card: Razorpay runs the subscription again.
    expectProcessed(
      await env.deliver(event("subscription.charged", "pay_h2", "active")),
    );
    state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(2);
    expect(state.subscription?.status).toBe("active");
    expect(state.membership?.status).toBe("active");

    // Its later end is seen as one, and ends the access.
    expectProcessed(
      await env.deliver(event("subscription.cancelled", null, "cancelled")),
    );
    state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("gives access for the last installment even when the end was reported first", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "installment");
    const installment = (n: number) =>
      stripeEvent(
        "invoice.paid",
        stripeInvoice(sale.metadata, {
          id: `in_i${n}`,
          paymentIntent: `pi_i${n}`,
          subscription: "sub_i",
          amount: AMOUNTS.installment,
          reason: "subscription_cycle",
        }),
      );
    expectProcessed(await env.deliver(installment(1)));
    expectProcessed(await env.deliver(installment(2)));
    endedSubscriptions.add("sub_i");
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(sale.metadata, "sub_i", "canceled"),
      ),
    );
    expect((await productState(env, sale.productId)).membership?.status).toBe(
      "expired",
    );
    expectProcessed(await env.deliver(installment(3)));
    const state = await productState(env, sale.productId);
    expect(state.paidInvoices).toHaveLength(3);
    expect(state.membership?.status).toBe("active");
    await env.runtime.close();
  });
});

describe.serial("payment webhooks: Razorpay products", () => {
  it("records a one-time order once and ignores payment.captured", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "one_time");
    const payment = {
      id: "pay_once",
      entity: "payment",
      amount: AMOUNTS.one_time,
      currency: "USD",
      status: "captured",
      order_id: sale.razorpayId,
      invoice_id: null,
      notes: [],
    };
    expectProcessed(
      await env.deliver({
        entity: "event",
        event: "payment.captured",
        payload: { payment: { entity: payment } },
      }),
    );
    const paid = {
      entity: "event",
      event: "order.paid",
      payload: {
        payment: { entity: payment },
        order: {
          entity: {
            id: sale.razorpayId,
            entity: "order",
            amount: AMOUNTS.one_time,
            amount_paid: AMOUNTS.one_time,
            currency: "USD",
            status: "paid",
            notes: sale.metadata,
          },
        },
      },
    };
    expectProcessed(await env.deliver(paid, "evt_order_paid"));
    expect(await env.deliver(paid, "evt_order_paid")).toMatchObject({
      status: 200,
      body: { duplicate: true },
    });
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(1);
    expect(state.paidInvoices).toHaveLength(1);
    expect(state.membership?.status).toBe("active");
    await env.runtime.close();
  });

  function charged(
    metadata: Record<string, string>,
    subscriptionId: string,
    paymentId: string,
    amount: number,
    subscription: Record<string, unknown> = {},
  ) {
    return {
      entity: "event",
      event: "subscription.charged",
      payload: {
        subscription: {
          entity: {
            id: subscriptionId,
            entity: "subscription",
            status: "active",
            current_end: PERIOD_END_SECONDS,
            notes: metadata,
            ...subscription,
          },
        },
        payment: {
          entity: {
            id: paymentId,
            entity: "payment",
            amount,
            currency: "USD",
            status: "captured",
            invoice_id: `inv_${paymentId}`,
          },
        },
      },
    };
  }

  it("counts each subscription.charged once, including the first, and refunds", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "subscription");
    const first = charged(
      sale.metadata,
      sale.razorpayId!,
      "pay_s1",
      AMOUNTS.subscription,
      {
        paid_count: 1,
        remaining_count: 119,
      },
    );
    expectProcessed(await env.deliver(first, "evt_s1"));
    expect(await env.deliver(first, "evt_s1")).toMatchObject({
      body: { duplicate: true },
    });
    expectProcessed(
      await env.deliver(
        charged(sale.metadata, sale.razorpayId!, "pay_s2", AMOUNTS.subscription, {
          paid_count: 2,
          remaining_count: 118,
        }),
      ),
    );
    let state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(2);
    expect(state.paidInvoices).toHaveLength(2);
    expect(state.membership).toMatchObject({
      status: "active",
      subscriptionId: sale.razorpayId,
    });

    expectProcessed(
      await env.deliver({
        entity: "event",
        event: "refund.processed",
        payload: {
          refund: {
            entity: { id: "rfnd_0", entity: "refund", payment_id: "pay_s1", amount: 300 },
          },
          payment: {
            entity: {
              id: "pay_s1",
              entity: "payment",
              amount: AMOUNTS.subscription,
              amount_refunded: 300,
              currency: "USD",
              refund_status: "partial",
            },
          },
        },
      }),
    );
    state = await productState(env, sale.productId);
    expect(
      state.payments.find((payment) => payment.providerPaymentId === "pay_s1"),
    ).toMatchObject({ status: "succeeded", refundedAmountMinor: 300 });
    expect(state.membership?.status).toBe("active");

    // The second refund returns the rest: the payment is now fully refunded
    // even though this refund alone is smaller than the payment.
    expectProcessed(
      await env.deliver({
        entity: "event",
        event: "refund.processed",
        payload: {
          refund: {
            entity: {
              id: "rfnd_1",
              entity: "refund",
              payment_id: "pay_s1",
              amount: AMOUNTS.subscription - 300,
            },
          },
          payment: {
            entity: {
              id: "pay_s1",
              entity: "payment",
              amount: AMOUNTS.subscription,
              amount_refunded: AMOUNTS.subscription,
              currency: "USD",
              refund_status: "partial",
            },
          },
        },
      }),
    );
    state = await productState(env, sale.productId);
    expect(
      state.payments.find((payment) => payment.providerPaymentId === "pay_s1")?.status,
    ).toBe("refunded");
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("charges an installment plan three times and keeps access when Razorpay completes it", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "installment");
    const created = calls.find(
      (call) => call.url === "https://api.razorpay.com/v1/subscriptions",
    );
    expect(JSON.parse(created!.body)).toMatchObject({ total_count: 3 });
    for (const [index, remaining] of [2, 1].entries()) {
      await env.deliver(
        charged(
          sale.metadata,
          sale.razorpayId!,
          `pay_e${index + 1}`,
          AMOUNTS.installment,
          {
            paid_count: index + 1,
            remaining_count: remaining,
          },
        ),
      );
    }
    expect(subscriptionCancelCalls()).toHaveLength(0);
    await env.deliver(
      charged(sale.metadata, sale.razorpayId!, "pay_e3", AMOUNTS.installment, {
        paid_count: 3,
        remaining_count: 0,
      }),
    );
    // Razorpay stops after `total_count` charges itself; no cancel needed.
    expect(subscriptionCancelCalls()).toHaveLength(0);
    expectProcessed(
      await env.deliver({
        entity: "event",
        event: "subscription.completed",
        payload: {
          subscription: {
            entity: {
              id: sale.razorpayId,
              status: "completed",
              notes: sale.metadata,
              remaining_count: 0,
            },
          },
        },
      }),
    );
    const state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(3);
    expect(state.membership?.status).toBe("active");
    expect(state.subscription?.status).toBe("expired");
    const listed = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/products",
      headers: sale.learner.headers,
    });
    expect((listed.body as { items: unknown[] }).items[0]).toMatchObject({
      subscription: { planKind: "installment", status: "completed" },
    });
    await env.runtime.close();
  });
});

describe.serial("webhook replay protection", () => {
  it("dedupes Razorpay on the signed body, not the event-id header", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "one_time");
    const payment = {
      id: "pay_replay",
      entity: "payment",
      amount: AMOUNTS.one_time,
      currency: "USD",
      status: "captured",
      order_id: sale.razorpayId,
      invoice_id: null,
      notes: [],
    };
    const paid = {
      entity: "event",
      event: "order.paid",
      created_at: 1735689600,
      payload: {
        payment: { entity: payment },
        order: {
          entity: {
            id: sale.razorpayId,
            entity: "order",
            amount: AMOUNTS.one_time,
            amount_paid: AMOUNTS.one_time,
            currency: "USD",
            status: "paid",
            notes: sale.metadata,
          },
        },
      },
    };
    expectProcessed(await env.deliver(paid, "hdr_1"));
    expect(await env.deliver(paid, "hdr_2")).toMatchObject({
      status: 200,
      body: { duplicate: true },
    });
    let state = await productState(env, sale.productId);
    expect(state.payments).toHaveLength(1);
    expect(state.paidInvoices).toHaveLength(1);

    // Payment captured, then partly and fully refunded: distinct events.
    const refunded = (id: string, amount: number, total: number, at: number) => ({
      entity: "event",
      event: "refund.processed",
      created_at: at,
      payload: {
        refund: { entity: { id, entity: "refund", payment_id: "pay_replay", amount } },
        payment: {
          entity: {
            ...payment,
            amount_refunded: total,
            refund_status: total >= AMOUNTS.one_time ? "full" : "partial",
          },
        },
      },
    });
    expectProcessed(
      await env.deliver(refunded("rfnd_a", 300, 300, 1735689700), "same_hdr"),
    );
    expectProcessed(
      await env.deliver(
        refunded("rfnd_b", AMOUNTS.one_time - 300, AMOUNTS.one_time, 1735689800),
        "same_hdr",
      ),
    );
    state = await productState(env, sale.productId);
    expect(state.payments[0]?.status).toBe("refunded");
    await env.runtime.close();
  });
});

describe.serial("payment webhooks: community checkouts", () => {
  it("counts a Stripe community subscription once, renews, and refunds the first charge", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "subscription");
    expect(
      new URLSearchParams(calls[0]!.body).get(
        "subscription_data[metadata][courselit_community_checkout_id]",
      ),
    ).toBe(join.checkoutId);
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(join.metadata, {
          id: "in_c1",
          paymentIntent: "pi_c1",
          subscription: "sub_c",
          amount: AMOUNTS.subscription,
          reason: "subscription_create",
        }),
      ),
    );
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(join.metadata, AMOUNTS.subscription, {
          subscription: "sub_c",
          invoice: "in_c1",
        }),
      ),
    );
    let state = await communityState(env, join);
    expect(state.payments).toHaveLength(1);
    expect(state.paidInvoices).toHaveLength(1);
    expect(state.membership?.status).toBe("active");

    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(join.metadata, {
          id: "in_c2",
          paymentIntent: "pi_c2",
          subscription: "sub_c",
          amount: AMOUNTS.subscription,
          reason: "subscription_cycle",
        }),
      ),
    );
    state = await communityState(env, join);
    expect(state.payments).toHaveLength(2);
    expect(state.paidInvoices).toHaveLength(2);

    // A partial refund of the renewal keeps the membership.
    expectProcessed(
      await env.deliver(
        stripeEvent("charge.refunded", {
          ...stripeCharge({ paymentIntent: "pi_c2", invoice: "in_c2", amount: AMOUNTS.subscription }),
          amount_refunded: 400,
          refunded: false,
        }),
      ),
    );
    state = await communityState(env, join);
    expect(
      state.payments.find((payment) => payment.providerPaymentId === "pi_c2"),
    ).toMatchObject({ status: "succeeded", refundedAmountMinor: 400 });
    expect(state.membership?.status).toBe("active");

    expectProcessed(
      await env.deliver(
        stripeEvent(
          "charge.refunded",
          stripeCharge({
            paymentIntent: "pi_c1",
            invoice: "in_c1",
            amount: AMOUNTS.subscription,
          }),
        ),
      ),
    );
    state = await communityState(env, join);
    expect(
      state.invoices.find((invoice) => invoice.providerInvoiceId === "in_c1")?.status,
    ).toBe("refunded");
    expect(state.membership?.status).toBe("expired");
    expect(subscriptionCancelCalls()).toHaveLength(1);
    await env.runtime.close();
  });

  it("charges a Stripe community installment plan three times and keeps access", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "installment");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(join.metadata, AMOUNTS.installment, {
          subscription: "sub_ce",
          invoice: "in_ce1",
        }),
      ),
    );
    for (const [id, reason] of [
      ["in_ce1", "subscription_create"],
      ["in_ce2", "subscription_cycle"],
    ] as const) {
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(join.metadata, {
            id,
            paymentIntent: `pi_${id}`,
            subscription: "sub_ce",
            amount: AMOUNTS.installment,
            reason,
          }),
        ),
      );
    }
    expect(subscriptionCancelCalls()).toHaveLength(0);
    await env.deliver(
      stripeEvent(
        "invoice.paid",
        stripeInvoice(join.metadata, {
          id: "in_ce3",
          paymentIntent: "pi_in_ce3",
          subscription: "sub_ce",
          amount: AMOUNTS.installment,
          reason: "subscription_cycle",
        }),
      ),
    );
    expect(subscriptionCancelCalls()).toHaveLength(1);
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(join.metadata, "sub_ce", "canceled"),
      ),
    );
    const state = await communityState(env, join);
    expect(state.payments).toHaveLength(3);
    expect(state.paidInvoices).toHaveLength(3);
    expect(state.membership?.status).toBe("active");
    await env.runtime.close();
  });
});

async function paidStripeSubscription(
  env: Env,
  kind: "subscription" | "installment",
  email?: string,
) {
  const sale = await buyProduct(env, kind, email);
  const subscriptionId = `sub_${sale.checkoutId}`;
  await env.deliver(
    stripeEvent(
      "checkout.session.completed",
      stripeSession(sale.metadata, AMOUNTS[kind], {
        subscription: subscriptionId,
        invoice: `in_${sale.checkoutId}`,
      }),
    ),
  );
  expect((await productState(env, sale.productId)).membership?.status).toBe("active");
  return { ...sale, subscriptionId };
}

describe.serial("buying again after a refund", () => {
  it("doesn't describe a one-time purchase with the refunded subscription", async () => {
    const env = await setup("stripe");
    const sale = await paidStripeSubscription(env, "subscription");
    await env.deliver(
      stripeEvent(
        "charge.refunded",
        stripeCharge({
          paymentIntent: `pi_${sale.checkoutId}`,
          invoice: null,
          amount: AMOUNTS.subscription,
        }),
      ),
    );
    expect((await productState(env, sale.productId)).membership?.status).not.toBe("active");

    const plan = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/plans`,
      headers: env.admin,
      body: PLANS.one_time,
    });
    const rebuy = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...sale.learner.headers, "idempotency-key": "rebuy-one-time" },
      body: {
        planId: (plan.body as { id: string }).id,
        returnUrl: "http://localhost:3000/checkout/complete",
      },
    });
    expect(rebuy.status).toBe(201);
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(checkoutMetadata(env), AMOUNTS.one_time, null, "pi_rebuy"),
      ),
    );

    const listed = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/products",
      headers: sale.learner.headers,
    });
    expect((listed.body as { items: unknown[] }).items[0]).toMatchObject({
      subscription: null,
    });
    await env.runtime.close();
  });
});

describe.serial("subscription cancellation", () => {
  it("lets a learner stop renewing and keeps access until the provider ends it", async () => {
    const env = await setup("stripe");
    const sale = await paidStripeSubscription(env, "subscription");
    const listedBefore = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/products",
      headers: sale.learner.headers,
    });
    expect((listedBefore.body as { items: unknown[] }).items[0]).toMatchObject({
      subscription: {
        planKind: "subscription",
        status: "active",
        learnerCanCancel: true,
      },
    });

    // Another learner cannot cancel it: they have no such subscription.
    const stranger = await env.signUp("stranger@example.com");
    const forbidden = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: stranger.headers,
      body: {},
    });
    expect(forbidden.status).toBe(404);
    expect(subscriptionCancelCalls()).toHaveLength(0);

    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({
      status: "cancelling",
      accessUntil: PERIOD_END.toISOString(),
      learnerCanCancel: false,
    });
    const [call] = subscriptionCancelCalls();
    expect(call).toMatchObject({
      method: "POST",
      url: `https://api.stripe.com/v1/subscriptions/${sale.subscriptionId}`,
    });
    expect(new URLSearchParams(call!.body).get("cancel_at_period_end")).toBe("true");
    const audit = await env.runtime.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "storefront_subscription.cancel_requested"));
    expect(audit).toHaveLength(1);

    // Cancelling twice is idempotent.
    const again = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(again.status).toBe(200);
    expect(subscriptionCancelCalls()).toHaveLength(1);

    // Stripe confirms the scheduled cancellation; access continues.
    await env.deliver(
      stripeEvent(
        "customer.subscription.updated",
        stripeSubscription(sale.metadata, sale.subscriptionId, "active", {
          cancel_at_period_end: true,
          cancel_at: PERIOD_END_SECONDS,
        }),
      ),
    );
    let state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("active");
    expect(state.subscription).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: true,
    });

    // At the end of the period Stripe deletes the subscription.
    await env.deliver(
      stripeEvent(
        "customer.subscription.deleted",
        stripeSubscription(sale.metadata, sale.subscriptionId, "canceled"),
      ),
    );
    state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("does not let a learner cancel the remaining installments", async () => {
    const env = await setup("stripe");
    const sale = await paidStripeSubscription(env, "installment");
    const response = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      details: { reason: "installment_plan_not_cancellable" },
    });
    expect(subscriptionCancelCalls()).toHaveLength(0);
    await env.runtime.close();
  });

  it("cancels at the end of the cycle on Razorpay", async () => {
    const razorpay = await setup("razorpay");
    const razorpaySale = await buyProduct(razorpay, "subscription");
    await razorpay.deliver(
      {
        entity: "event",
        event: "subscription.charged",
        payload: {
          subscription: {
            entity: {
              id: razorpaySale.razorpayId,
              status: "active",
              notes: razorpaySale.metadata,
            },
          },
          payment: {
            entity: { id: "pay_c1", amount: AMOUNTS.subscription, currency: "USD" },
          },
        },
      },
      "evt_rzp_cancel",
    );
    const razorpayCancel = await dispatch(razorpay.runtime, {
      method: "POST",
      path: `/v1/learner/products/${razorpaySale.productId}/subscription/cancel`,
      headers: razorpaySale.learner.headers,
      body: {},
    });
    expect(razorpayCancel.body).toMatchObject({ status: "cancelling" });
    const [razorpayCall] = subscriptionCancelCalls();
    expect(razorpayCall?.url).toBe(
      `https://api.razorpay.com/v1/subscriptions/${razorpaySale.razorpayId}/cancel`,
    );
    expect(JSON.parse(razorpayCall!.body)).toEqual({ cancel_at_cycle_end: 1 });
    await razorpay.runtime.close();
  });

  it("lets a creator cancel at period end or remove access, with product permission", async () => {
    const env = await setup("stripe");
    const sale = await paidStripeSubscription(env, "subscription");
    const customerId = sale.learner.account.publicId;

    // A staff member who can only read products may not change access.
    const [memberAccount] = await env.runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, env.world.schoolA.id),
          eq(schema.schoolAccounts.email, env.world.member.email),
        ),
      );
    await env.runtime.db
      .update(schema.memberships)
      .set({ permissions: ["products:read"], presetId: null, version: 2 })
      .where(eq(schema.memberships.schoolAccountId, memberAccount!.id));
    const memberHeaders = {
      cookie: env.world.member.sessionCookie,
      "x-school-id": env.world.schoolA.publicId,
    };
    for (const action of ["subscription/cancel", "remove-access"]) {
      const denied = await dispatch(env.runtime, {
        method: "POST",
        path: `/v1/products/${sale.productId}/customers/${customerId}/${action}`,
        headers: memberHeaders,
        body: {},
      });
      expect(denied.status).toBe(403);
    }
    expect(subscriptionCancelCalls()).toHaveLength(0);

    const customers = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/products/${sale.productId}/customers`,
      headers: env.admin,
    });
    expect((customers.body as { items: unknown[] }).items[0]).toMatchObject({
      id: customerId,
      subscription: { planKind: "subscription", status: "active" },
    });

    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/customers/${customerId}/subscription/cancel`,
      headers: env.admin,
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: "cancelling" });
    expect(subscriptionCancelCalls()[0]).toMatchObject({ method: "POST" });
    expect((await productState(env, sale.productId)).membership?.status).toBe("active");

    const removed = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/customers/${customerId}/remove-access`,
      headers: env.admin,
      body: {},
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({
      customerId,
      membershipStatus: "expired",
      subscription: { status: "cancelled" },
    });
    expect(subscriptionCancelCalls()[1]).toMatchObject({
      method: "DELETE",
      url: `https://api.stripe.com/v1/subscriptions/${sale.subscriptionId}`,
    });
    const state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("expired");
    expect(state.subscription?.status).toBe("cancelled");
    const audit = await env.runtime.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "product_customer.access_removed"));
    expect(audit).toHaveLength(1);

    const repeat = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/customers/${customerId}/remove-access`,
      headers: env.admin,
      body: {},
    });
    expect(repeat.status).toBe(409);

    // One-time purchases can be removed too, without any provider call.
    const oneTime = await buyProduct(env, "one_time", "one-time-removal@example.com");
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(oneTime.metadata, AMOUNTS.one_time, null, "pi_removal"),
      ),
    );
    const callsBefore = subscriptionCancelCalls().length;
    const removedOneTime = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${oneTime.productId}/customers/${oneTime.learner.account.publicId}/remove-access`,
      headers: env.admin,
      body: {},
    });
    expect(removedOneTime.status).toBe(200);
    expect(removedOneTime.body).toMatchObject({ subscription: null });
    expect(subscriptionCancelCalls()).toHaveLength(callsBefore);
    expect((await productState(env, oneTime.productId)).membership?.status).toBe(
      "expired",
    );
    await env.runtime.close();
  });
});

describe.serial("continuing a checkout left unpaid", () => {
  /** Payments opened at the provider; each could be paid once. */
  const opened = () =>
    calls.filter(
      (call) =>
        call.method === "POST" && /\/(sessions|orders|subscriptions)$/.test(call.url),
    ).length;

  async function leave(provider: ProviderName, kind: PlanKind) {
    const env = await setup(provider);
    const sale = await buyProduct(env, kind, "first@example.com");
    const learner = await env.signUp("leaves@example.com");
    const session = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
      headers: learner.headers,
      body: { productId: sale.productId, planId: sale.planId },
    });
    expect(session.status).toBe(201);
    const start = () =>
      dispatch(env.runtime, {
        method: "POST",
        path: `/v1/learner/checkout-sessions/${(session.body as { id: string }).id}/checkout`,
        headers: learner.headers,
        body: { returnUrl: "http://localhost:3000/checkout" },
      });
    const first = await start();
    expect(first.status).toBe(201);
    return { env, sale, start, first: first.body as Record<string, unknown> };
  }

  it("goes back to the same Stripe payment, and says when it was paid", async () => {
    const { env, start, first } = await leave("stripe", "one_time");
    const created = opened();
    expect(await start()).toMatchObject({
      status: 201,
      body: { id: first.id, status: "pending", checkoutUrl: first.checkoutUrl },
    });
    expect(opened()).toBe(created);
    await env.deliver(
      stripeEvent(
        "checkout.session.completed",
        stripeSession(checkoutMetadata(env), AMOUNTS.one_time, {
          subscription: "",
          invoice: "in_back",
        }),
      ),
    );
    expect(await start()).toMatchObject({
      status: 201,
      body: { id: first.id, status: "paid" },
    });
    expect(opened()).toBe(created);
    await env.runtime.close();
  });

  it("opens the same Razorpay order or subscription again", async () => {
    for (const kind of ["one_time", "subscription"] as const) {
      const { env, start, first } = await leave("razorpay", kind);
      expect(first.checkoutData).toBeTruthy();
      const created = opened();
      expect(await start()).toMatchObject({
        status: 201,
        body: { id: first.id, status: "pending", checkoutData: first.checkoutData },
      });
      expect(opened()).toBe(created);
      await env.runtime.close();
    }
  });

  it("refuses once the plan is no longer sold, so a new checkout is needed", async () => {
    const { env, sale, start } = await leave("stripe", "one_time");
    const replacement = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/plans`,
      headers: env.admin,
      body: PLANS.subscription,
    });
    expect(replacement.status).toBe(201);
    await env.runtime.db
      .update(schema.storefrontPlans)
      .set({ status: "archived", isDefault: false })
      .where(eq(schema.storefrontPlans.publicId, sale.planId));
    expect(await start()).toMatchObject({
      status: 409,
      body: { details: { reason: "idempotency_key_reused" } },
    });
    await env.runtime.close();
  });

  it("keeps the price the learner saw when the plan's price is edited", async () => {
    const { env, sale, start, first } = await leave("stripe", "one_time");
    const edited = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/plans/${sale.planId}`,
      headers: env.admin,
      body: { oneTimeAmount: 30 },
    });
    expect(edited.status).toBe(200);
    expect(await start()).toMatchObject({
      status: 201,
      body: { id: first.id, amountMinor: 2500, checkoutUrl: first.checkoutUrl },
    });
    await env.runtime.close();
  });

  it("doesn't ask for the reason to join a second time", async () => {
    const env = await setup("stripe");
    const joined = await joinCommunity(env, "one_time");
    const [plan] = await env.runtime.db
      .select()
      .from(schema.storefrontPlans)
      .where(eq(schema.storefrontPlans.entityId, joined.communityId));
    await env.runtime.db.update(schema.communities).set({ autoAcceptMembers: false });
    const again = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${joined.communityId}/checkout`,
      headers: {
        ...joined.learner.headers,
        "idempotency-key": "join-community-one_time@example.com",
      },
      body: { planId: plan!.publicId, returnUrl: "http://localhost:3000/done" },
    });
    expect(again).toMatchObject({ status: 201, body: { status: "pending" } });
    await env.runtime.close();
  });
});

describe.serial("checkouts the provider refuses", () => {
  it("leaves no failed customer behind and tells the team once", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time", "first@example.com");

    refuseCheckouts = true;
    const tryToBuy = async (email: string) => {
      const learner = await env.signUp(email);
      return dispatch(env.runtime, {
        method: "POST",
        path: "/v1/learner/checkout",
        headers: { ...learner.headers, "idempotency-key": `refused-${email}` },
        body: { planId: sale.planId, returnUrl: "http://localhost:3000/checkout/complete" },
      });
    };
    const refused = await tryToBuy("refused@example.com");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "checkout_refused" } });
    expect(await tryToBuy("refused-again@example.com")).toMatchObject({ status: 409 });

    // Neither learner paid, so neither is on the product's customer list.
    const memberships = await env.runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityId, sale.productId));
    expect(memberships.map((membership) => membership.schoolAccountId)).toEqual([
      sale.learner.account.id,
    ]);
    // The owner hears about it once, not once per learner.
    const alerts = await env.runtime.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.type, "checkout_refused"));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      title: "Stripe refused a checkout",
      href: "/settings/payment",
    });

    refuseCheckouts = false;
    expect((await tryToBuy("later@example.com")).status).toBe(201);
    await env.runtime.close();
  });
});

describe.serial("contact deletion", () => {
  it("cancels product subscriptions with the provider before deleting a contact", async () => {
    const env = await setup("stripe");
    const sale = await paidStripeSubscription(env, "subscription");
    const contactId = sale.learner.account.publicId;

    // Provider down: nothing changes and the creator is told why.
    failSubscriptionCalls = true;
    const failed = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/contacts/${contactId}`,
      headers: env.admin,
      body: {},
    });
    expect(failed.status).toBe(409);
    expect(failed.body).toMatchObject({ details: { reason: "provider_unavailable" } });
    let state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("active");
    const [unchanged] = await env.runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, sale.learner.account.id));
    expect(unchanged?.status).toBe("active");

    failSubscriptionCalls = false;
    calls = [];
    const deleted = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/contacts/${contactId}`,
      headers: env.admin,
      body: {},
    });
    expect(deleted.status).toBe(200);
    expect(
      subscriptionCancelCalls().map((call) => `${call.method} ${call.url}`),
    ).toEqual([
      `DELETE https://api.stripe.com/v1/subscriptions/${sale.subscriptionId}`,
    ]);
    state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("cancelled");
    await env.runtime.close();
  });
});

describe.serial("a learner billed twice, or for something they lost", () => {
  const post = (
    env: Env,
    path: string,
    headers: Record<string, string>,
    body: unknown = {},
  ) => dispatch(env.runtime, { method: "POST", path, headers, body });

  const buyAgain = (
    env: Env,
    sale: { planId: string; learner: { headers: Record<string, string> } },
    key: string,
  ) =>
    post(
      env,
      "/v1/learner/checkout",
      { ...sale.learner.headers, "idempotency-key": key },
      { planId: sale.planId, returnUrl: "http://localhost:3000/checkout/complete" },
    );

  type Join = Awaited<ReturnType<typeof joinCommunity>>;
  const joinAgain = (env: Env, join: Join, key: string) =>
    post(
      env,
      `/v1/learner/communities/${join.communityId}/checkout`,
      { ...join.learner.headers, "idempotency-key": key },
      {
        planId: join.metadata.courselit_community_plan_id,
        returnUrl: "http://localhost:3000/community/checkout/complete",
      },
    );
  const leave = (env: Env, join: Join) =>
    post(
      env,
      `/v1/learner/communities/${join.communityId}/leave`,
      join.learner.headers,
    );

  /** Pays a checkout: payment intent `pi_<n>`, and `sub_<n>` when recurring. */
  async function pay(
    env: Env,
    metadata: Record<string, string>,
    kind: PlanKind,
    n: string,
    amount: number = AMOUNTS[kind],
  ) {
    const recurring =
      kind === "one_time" ? null : { subscription: `sub_${n}`, invoice: `in_${n}` };
    expectProcessed(
      await env.deliver(
        stripeEvent("checkout.session.completed", {
          ...stripeSession(metadata, amount, recurring, `pi_${n}`),
          id: `cs_${n}`,
        }),
      ),
    );
  }

  const refund = (env: Env, n: string, amount: number, metadata = {}) =>
    env.deliver(
      stripeEvent("charge.refunded", {
        ...stripeCharge({ paymentIntent: `pi_${n}`, invoice: null, amount }),
        metadata,
      }),
    );

  const reportSubscription = (
    env: Env,
    metadata: Record<string, string>,
    n: string,
    status: string,
  ) =>
    env.deliver(
      stripeEvent(
        status === "canceled"
          ? "customer.subscription.deleted"
          : "customer.subscription.updated",
        stripeSubscription(metadata, `sub_${n}`, status),
      ),
    );

  const cancelled = () =>
    subscriptionCancelCalls().map((call) => `${call.method} ${call.url.split("/").pop()}`);

  const communitySubs = async (env: Env) =>
    Object.fromEntries(
      (await env.runtime.db.select().from(schema.communitySubscriptions)).map((row) => [
        row.providerSubscriptionId,
        row.status,
      ]),
    );

  async function purchases(env: Env, headers: Record<string, string>) {
    const response = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers,
    });
    return (
      response.body as {
        items: Array<{ status: string; subscription: { status: string } | null }>;
      }
    ).items;
  }

  it("refuses a second community subscription beside one being retried", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "subscription");
    await pay(env, join.metadata, "subscription", "A");
    expectProcessed(await reportSubscription(env, join.metadata, "A", "past_due"));
    expect((await communityState(env, join)).membership?.status).toBe("payment_failed");

    expect(await joinAgain(env, join, "again")).toMatchObject({
      status: 409,
      body: { details: { reason: "subscription_past_due" } },
    });
    // Where the learner can stop it.
    expect((await purchases(env, join.learner.headers))[0]?.subscription).toEqual({
      status: "past_due",
      accessUntil: null,
    } as never);

    // Provider down: they are told, and nothing is recorded as cancelled.
    failSubscriptionCalls = true;
    expect(await leave(env, join)).toMatchObject({
      status: 409,
      body: { details: { reason: "provider_unavailable" } },
    });
    failSubscriptionCalls = false;
    calls = [];
    expect(await leave(env, join)).toMatchObject({
      status: 200,
      body: { left: true, accessEndsAt: null },
    });
    // At once: Stripe would keep retrying a subscription cancelled at its end.
    expect(cancelled()).toEqual(["DELETE sub_A"]);
    expect(await communitySubs(env)).toEqual({ sub_A: "cancelled" });
    expect((await communityState(env, join)).membership?.status).toBe("expired");
    expectProcessed(await reportSubscription(env, join.metadata, "A", "canceled"));

    expect((await joinAgain(env, join, "after-leaving")).status).toBe(201);
    await pay(env, checkoutMetadata(env), "subscription", "B");
    expect(await communitySubs(env)).toEqual({ sub_A: "cancelled", sub_B: "active" });
    expect((await communityState(env, join)).membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("lets a community installment member with a failed payment leave", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "installment");
    await pay(env, join.metadata, "installment", "A");
    await reportSubscription(env, join.metadata, "A", "past_due");
    expect((await purchases(env, join.learner.headers))[0]?.subscription?.status).toBe(
      "past_due",
    );
    calls = [];
    expect((await leave(env, join)).body).toEqual({ left: true, accessEndsAt: null });
    expect(cancelled()).toEqual(["DELETE sub_A"]);
    await env.runtime.close();
  });

  it("ignores a failed renewal reported after it was paid", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await pay(env, sale.metadata, "subscription", "A");
    const join = await joinCommunity(env, "subscription");
    await pay(env, join.metadata, "subscription", "B");
    // Delivered late: Stripe runs both again by now.
    const late = ["A", "B"].map((n) =>
      stripeEvent(
        "customer.subscription.updated",
        stripeSubscription(n === "A" ? sale.metadata : join.metadata, `sub_${n}`, "past_due"),
      ),
    );
    subscriptionStatus = "active";
    failSubscriptionCalls = true;
    // Stripe can't say: the event is retried, not misjudged.
    for (const event of late) expect((await env.deliver(event)).status).toBe(400);
    failSubscriptionCalls = false;
    for (const event of late) {
      expect(await env.deliver(event)).toMatchObject({ body: { status: "ignored" } });
    }
    const product = await productState(env, sale.productId);
    expect(product.membership?.status).toBe("active");
    expect(product.subscription?.status).toBe("active");
    expect((await communityState(env, join)).membership?.status).toBe("active");
    expect(await communitySubs(env)).toEqual({ sub_B: "active" });
    await env.runtime.close();
  });

  it("gives access back when a failed renewal is written off", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await pay(env, sale.metadata, "subscription", "A");
    await reportSubscription(env, sale.metadata, "A", "past_due");
    expect((await productState(env, sale.productId)).membership?.status).toBe(
      "payment_failed",
    );
    expectProcessed(await reportSubscription(env, sale.metadata, "A", "active"));
    const state = await productState(env, sale.productId);
    expect(state.membership?.status).toBe("active");
    expect(state.subscription?.status).toBe("active");
    await env.runtime.close();
  });

  it("lets a learner cancel a product subscription being retried", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await pay(env, sale.metadata, "subscription", "A");
    await reportSubscription(env, sale.metadata, "A", "past_due");
    expect((await purchases(env, sale.learner.headers))[0]?.subscription?.status).toBe(
      "past_due",
    );
    calls = [];
    const response = await post(
      env,
      `/v1/learner/products/${sale.productId}/subscription/cancel`,
      sale.learner.headers,
    );
    expect(response).toMatchObject({ status: 200, body: { status: "cancelled" } });
    expect(cancelled()).toEqual(["DELETE sub_A"]);
    const state = await productState(env, sale.productId);
    expect(state.subscription?.status).toBe("cancelled");
    expect(state.membership?.status).toBe("expired");
    const mails = (await env.runtime.db.select().from(schema.integrationOutboxJobs))
      .map((job) => job.payload as { subject?: string; text?: string })
      .filter((mail) => /subscription is cancelled/.test(mail.subject ?? ""));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).not.toContain("keep access");
    expect((await buyAgain(env, sale, "after-cancelling")).status).toBe(201);
    await env.runtime.close();
  });

  it("cancels at once when staff stop a product subscription being retried", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await pay(env, sale.metadata, "subscription", "A");
    await reportSubscription(env, sale.metadata, "A", "past_due");
    calls = [];
    const response = await post(
      env,
      `/v1/products/${sale.productId}/customers/${sale.learner.account.publicId}/subscription/cancel`,
      env.admin,
    );
    expect(response).toMatchObject({ status: 200, body: { status: "cancelled" } });
    expect(cancelled()).toEqual(["DELETE sub_A"]);
    await env.runtime.close();
  });

  for (const kind of ["one_time", "subscription"] as const) {
    it(`keeps the other purchase when a duplicate ${kind} payment is refunded`, async () => {
      for (const [refunded, kept] of [
        ["1", "2"],
        ["2", "1"],
      ] as const) {
        const env = await setup("stripe");
        const sale = await buyProduct(env, kind);
        // Both checkouts were open in two tabs, and both get paid.
        expect((await buyAgain(env, sale, "second-tab")).status).toBe(201);
        const second = checkoutMetadata(env);
        await pay(env, sale.metadata, kind, "1");
        await pay(env, second, kind, "2");
        calls = [];
        expectProcessed(await refund(env, refunded, AMOUNTS[kind]));

        const state = await productState(env, sale.productId);
        const keptCheckout = kept === "1" ? sale.metadata : second;
        expect(state.membership).toMatchObject({
          status: "active",
          sessionId: keptCheckout.courselit_checkout_id!,
          subscriptionId: kind === "subscription" ? `sub_${kept}` : null,
        });
        // Only the refunded subscription stops, and at the provider too.
        expect(cancelled()).toEqual(
          kind === "subscription" ? [`DELETE sub_${refunded}`] : [],
        );
        if (kind === "subscription") {
          expect(
            state.subscriptions.find(
              (row) => row.providerSubscriptionId === `sub_${kept}`,
            )?.status,
          ).toBe("active");
        }
        const mails = (await env.runtime.db.select().from(schema.integrationOutboxJobs))
          .map((job) => JSON.stringify(job.payload))
          .filter((mail) => mail.includes("no longer have access"));
        expect(mails).toEqual([]);

        // The last one refunded: nothing is left to give access.
        expectProcessed(await refund(env, kept, AMOUNTS[kind]));
        expect((await productState(env, sale.productId)).membership?.status).toBe(
          "expired",
        );
        await env.runtime.close();
      }
    });
  }

  it("retries a refund whose duplicate subscription can't be cancelled", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await buyAgain(env, sale, "second-tab");
    const second = checkoutMetadata(env);
    await pay(env, sale.metadata, "subscription", "1");
    await pay(env, second, "subscription", "2");
    failSubscriptionCalls = true;
    const event = stripeEvent(
      "charge.refunded",
      stripeCharge({ paymentIntent: "pi_1", invoice: null, amount: 1000 }),
    );
    expect((await env.deliver(event)).status).toBe(400);
    expect(
      (await productState(env, sale.productId)).payments.map((row) => row.status),
    ).toEqual(["succeeded", "succeeded"]);
    failSubscriptionCalls = false;
    calls = [];
    expectProcessed(await env.deliver(event));
    expect(cancelled()).toEqual(["DELETE sub_1"]);
    await env.runtime.close();
  });

  it("doesn't bring back a purchase whose access staff had removed", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time");
    await pay(env, sale.metadata, "one_time", "1");
    const removed = await post(
      env,
      `/v1/products/${sale.productId}/customers/${sale.learner.account.publicId}/remove-access`,
      env.admin,
    );
    expect(removed.status).toBe(200);
    // The clock stands still, so the first purchase is moved a day back.
    await env.runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({ completedAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000) });
    expect((await buyAgain(env, sale, "rebuy")).status).toBe(201);
    await pay(env, checkoutMetadata(env), "one_time", "2");
    expectProcessed(await refund(env, "2", AMOUNTS.one_time));
    expect((await productState(env, sale.productId)).membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("keeps a community and its included products when a duplicate is refunded", async () => {
    const env = await setup("stripe");
    const included = await buyProduct(env, "one_time", "other@example.com");
    const join = await joinCommunity(env, "subscription");
    await env.runtime.db
      .update(schema.storefrontPlans)
      .set({ includedProducts: [included.productId] })
      .where(
        eq(schema.storefrontPlans.publicId, join.metadata.courselit_community_plan_id!),
      );
    expect((await joinAgain(env, join, "second-tab")).status).toBe(201);
    const second = checkoutMetadata(env);
    await pay(env, join.metadata, "subscription", "1");
    await pay(env, second, "subscription", "2");
    const includedAccess = async () =>
      (
        await env.runtime.db
          .select()
          .from(schema.learnerMemberships)
          .where(
            and(
              eq(schema.learnerMemberships.schoolAccountId, join.learner.account.id),
              eq(schema.learnerMemberships.isIncludedInPlan, true),
            ),
          )
      ).map((row) => row.status);
    expect(await includedAccess()).toEqual(["active"]);
    calls = [];

    expectProcessed(await refund(env, "2", AMOUNTS.subscription));
    expect(cancelled()).toEqual(["DELETE sub_2"]);
    expect(await communitySubs(env)).toEqual({ sub_1: "active", sub_2: "cancelled" });
    expect((await communityState(env, join)).membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_1",
    });
    expect(await includedAccess()).toEqual(["active"]);

    expectProcessed(await refund(env, "1", AMOUNTS.subscription));
    expect(await communitySubs(env)).toEqual({ sub_1: "cancelled", sub_2: "cancelled" });
    expect((await communityState(env, join)).membership?.status).toBe("expired");
    expect(await includedAccess()).toEqual(["expired"]);
    await env.runtime.close();
  });

  it("cancels a refunded community subscription that no longer owns the membership", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "subscription");
    await joinAgain(env, join, "second-tab");
    const second = checkoutMetadata(env);
    await pay(env, join.metadata, "subscription", "1");
    await pay(env, second, "subscription", "2");
    calls = [];
    expectProcessed(await refund(env, "1", AMOUNTS.subscription));
    expect(cancelled()).toEqual(["DELETE sub_1"]);
    expect((await communityState(env, join)).membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_2",
    });
    await env.runtime.close();
  });

  it("never reads a provider error, or a retried renewal, as a lapsed subscription", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "subscription");
    await pay(env, sale.metadata, "subscription", "P");
    const join = await joinCommunity(env, "subscription");
    await pay(env, join.metadata, "subscription", "C");
    const unchanged = async (key: string) => {
      expect(await buyAgain(env, sale, `product-${key}`)).toMatchObject({
        status: 409,
        body: { details: { reason: "already_member" } },
      });
      expect((await joinAgain(env, join, `community-${key}`)).body).toMatchObject({
        status: "paid",
      });
      expect((await productState(env, sale.productId)).membership?.status).toBe("active");
      expect((await communityState(env, join)).membership?.status).toBe("active");
    };
    failSubscriptionCalls = true;
    await unchanged("outage");
    failSubscriptionCalls = false;
    subscriptionStatus = "past_due";
    await unchanged("retrying");

    // Once Stripe says it is over, they can subscribe again.
    subscriptionStatus = "canceled";
    expect((await buyAgain(env, sale, "product-ended")).status).toBe(201);
    expect((await joinAgain(env, join, "community-ended")).status).toBe(201);
    await env.runtime.close();
  });

  it("holds a refund until its payment is recorded, but not for ever", async () => {
    const env = await setup("stripe");
    const sale = await buyProduct(env, "one_time");
    const early = stripeEvent("charge.refunded", {
      ...stripeCharge({ paymentIntent: "pi_1", invoice: null, amount: 2500 }),
      metadata: sale.metadata,
    });
    expect((await env.deliver(early)).status).toBe(400);
    await pay(env, sale.metadata, "one_time", "1");
    // Stripe's retry finds the payment.
    expectProcessed(await env.deliver(early));
    const state = await productState(env, sale.productId);
    expect(state.payments[0]).toMatchObject({
      status: "refunded",
      refundedAmountMinor: 2500,
    });
    expect(state.membership?.status).toBe("expired");

    const unknown = {
      ...stripeCharge({ paymentIntent: "pi_unknown", invoice: null, amount: 2500 }),
      metadata: sale.metadata,
    };
    expect(
      await env.deliver({
        ...stripeEvent("charge.refunded", unknown),
        created: NOW_SECONDS - 25 * 60 * 60,
      }),
    ).toMatchObject({ status: 200, body: { status: "ignored" } });
    // The school's, but not for one of our checkouts.
    expect(
      await env.deliver(
        stripeEvent("charge.refunded", {
          ...unknown,
          metadata: { courselit_school_id: env.world.schoolA.publicId },
        }),
      ),
    ).toMatchObject({ status: 200, body: { status: "ignored" } });
    await env.runtime.close();
  });

  it("holds an early Razorpay refund, which names only the order", async () => {
    const env = await setup("razorpay");
    const sale = await buyProduct(env, "one_time");
    const early = await env.deliver({
      entity: "event",
      event: "refund.processed",
      created_at: NOW_SECONDS,
      payload: {
        payment: {
          entity: {
            id: "pay_early",
            order_id: sale.razorpayId,
            amount: 2500,
            amount_refunded: 2500,
            refund_status: "full",
            currency: "USD",
          },
        },
        refund: { entity: { id: "rfnd_early", payment_id: "pay_early", amount: 2500 } },
      },
    });
    expect(early.status).toBe(400);
    await env.runtime.close();
  });

  describe("after the school switches provider or resets its settings", () => {
    /** The settings the school keeps, with `provider` selected (null: reset). */
    async function select(env: Env, provider: ProviderName | null) {
      // Use the school's own settings, not the provider the test injected.
      (env.runtime as { paymentProvider?: PaymentProvider }).paymentProvider = undefined;
      await env.runtime.db
        .update(schema.schools)
        .set({
          paymentSettingsEncrypted: encryptIntegrationSecret(
            JSON.stringify({
              ...(provider ? { provider } : {}),
              stripe: {
                secretKey: "sk_test_courselit",
                webhookSecret: STRIPE_WEBHOOK_SECRET,
              },
              razorpay: {
                keyId: "rzp_test_key",
                keySecret: "rzp_test_secret",
                webhookSecret: RAZORPAY_WEBHOOK_SECRET,
              },
            }),
          ),
        })
        .where(eq(schema.schools.id, env.world.schoolA.id));
    }

    for (const provider of ["razorpay", null] as const) {
      it(`leaves, removes and refunds with the old one (${provider ?? "reset"})`, async () => {
        const env = await setup("stripe");
        const join = await joinCommunity(env, "subscription");
        await pay(env, join.metadata, "subscription", "A");
        await select(env, provider);
        calls = [];
        expect(await leave(env, join)).toMatchObject({
          status: 200,
          body: { left: false, accessEndsAt: PERIOD_END.toISOString() },
        });
        expect(cancelled()).toEqual(["POST sub_A"]);

        calls = [];
        const membership = (await communityState(env, join)).membership!;
        const removed = await dispatch(env.runtime, {
          method: "PATCH",
          path: `/v1/community-memberships/${membership.publicId}`,
          headers: env.admin,
          body: { status: "rejected", rejectionReason: "Off topic" },
        });
        expect(removed.status).toBe(200);
        expect(calls.every((call) => call.url.startsWith("https://api.stripe.com/"))).toBe(
          true,
        );
        expect(cancelled()).toEqual(["DELETE sub_A"]);
        await env.runtime.close();
      });
    }

    it("refunds a paid join request with the old one", async () => {
      const env = await setup("stripe");
      const join = await joinCommunity(env, "subscription");
      await env.runtime.db
        .update(schema.communities)
        .set({ autoAcceptMembers: false })
        .where(eq(schema.communities.publicId, join.communityId));
      await pay(env, join.metadata, "subscription", "A");
      expect((await communityState(env, join)).membership?.status).toBe("pending");
      await select(env, "razorpay");
      calls = [];
      expect((await leave(env, join)).body).toMatchObject({ left: true });
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
        "POST https://api.stripe.com/v1/refunds",
        "DELETE https://api.stripe.com/v1/subscriptions/sub_A",
      ]);
      await env.runtime.close();
    });
  });

  it("lets a community subscriber leave while the school is read-only", async () => {
    const env = await setup("stripe");
    const join = await joinCommunity(env, "subscription");
    await pay(env, join.metadata, "subscription", "A");
    await env.runtime.db
      .update(schema.schools)
      .set({ status: "read_only" })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    calls = [];
    expect((await leave(env, join)).status).toBe(200);
    expect(cancelled()).toEqual(["POST sub_A"]);
    await env.runtime.close();
  });
});
