// Free trials on product subscription plans, driven end to end through the
// real provider classes (signed webhooks, real event mapping) against
// commerce. No plan can be given a trial through the API yet, so the tests
// set `trial_days` on the plan row directly.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { type PaymentProvider, paymentProviderFromSettings } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const NOW = new Date("2026-03-05T00:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const DAY_SECONDS = 86_400;
/** What CourseLit computes for a 7-day trial started now. */
const COMPUTED_TRIAL_END = new Date(NOW.getTime() + 7 * DAY_SECONDS * 1000);
/** What the provider reports; an hour later, so "the provider's wins" shows. */
const TRIAL_END_SECONDS = NOW_SECONDS + 7 * DAY_SECONDS + 3600;
const TRIAL_END = new Date(TRIAL_END_SECONDS * 1000);
const PERIOD_END_SECONDS = TRIAL_END_SECONDS + 30 * DAY_SECONDS;
const PRICE = 1000;

const STRIPE_WEBHOOK_SECRET = "whsec_courselit_trials";
const RAZORPAY_WEBHOOK_SECRET = "razorpay_courselit_trials";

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
// Outbound provider API stub.
// ---------------------------------------------------------------------------

type ProviderCall = { method: string; url: string; body: string };
let calls: ProviderCall[] = [];
let refuseCheckouts = false;
/** Runs while the provider handles a call, before it answers. */
let duringCall: ((call: ProviderCall) => Promise<void>) | null = null;
/** Provider calls to these URLs fail. */
let failingUrl: RegExp | null = null;
/** What Stripe last said about each subscription in an event; asking it says the same. */
const reportedStatuses = new Map<string, string>();
const originalFetch = globalThis.fetch;

function providerResponse(method: string, url: string): unknown {
  const n = calls.length;
  if (url === "https://api.stripe.com/v1/checkout/sessions") {
    return { id: `cs_test_${n}`, url: `https://checkout.stripe.test/cs_test_${n}` };
  }
  if (url === "https://api.stripe.com/v1/coupons") return { id: `coupon_${n}` };
  if (url.startsWith("https://api.stripe.com/v1/subscriptions/")) {
    const id = decodeURIComponent(url.split("/").pop()!);
    if (method === "POST") {
      return {
        id,
        object: "subscription",
        status: "trialing",
        cancel_at_period_end: true,
        cancel_at: PERIOD_END_SECONDS,
        current_period_end: PERIOD_END_SECONDS,
      };
    }
    return {
      id,
      object: "subscription",
      status:
        method === "DELETE" ? "canceled" : (reportedStatuses.get(id) ?? "active"),
    };
  }
  if (url === "https://api.razorpay.com/v1/plans") return { id: `plan_rzp_${n}` };
  if (url === "https://api.razorpay.com/v1/subscriptions")
    return { id: `sub_rzp_${n}` };
  if (url.startsWith("https://api.razorpay.com/v1/subscriptions/")) {
    // The cycle-end cancel "succeeds" and reports a later end than the trial.
    return { id: url.split("/")[5], status: "active", current_end: PERIOD_END_SECONDS };
  }
  return null;
}

beforeEach(() => {
  reportedStatuses.clear();
  calls = [];
  refuseCheckouts = false;
  duringCall = null;
  failingUrl = null;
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
    const call = { method, url, body: typeof init?.body === "string" ? init.body : "" };
    calls.push(call);
    if (duringCall) await duringCall(call);
    if (failingUrl?.test(url)) {
      return new Response(JSON.stringify({ error: { description: "unavailable" } }), {
        status: 503,
      });
    }
    if (refuseCheckouts && url === "https://api.stripe.com/v1/checkout/sessions") {
      return new Response(
        JSON.stringify({ error: { message: "Invalid API Key provided" } }),
        {
          status: 401,
        },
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

function subscriptionCalls() {
  return calls.filter(
    (call) =>
      (call.url.includes("/v1/subscriptions/") && call.method !== "GET") ||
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

function signed(provider: ProviderName, event: unknown) {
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
      "x-razorpay-event-id": `evt_rzp_${++eventSequence}`,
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

function razorpayEvent(event: string, payload: Record<string, unknown>) {
  return {
    entity: "event",
    id: `rzp_evt_${++eventSequence}`,
    event,
    payload,
    created_at: NOW_SECONDS,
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

  async function deliver(event: unknown) {
    const { rawBody, headers } = signed(providerName, event);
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

/** A published product with a monthly plan offering a free trial. */
async function trialProduct(
  env: Env,
  options: { trialDays?: number | null; requirePaymentMethod?: boolean } = {},
) {
  const product = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: env.admin,
    body: { title: "Trial course" },
  });
  const productId = (product.body as { id: string }).id;
  const plan = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: env.admin,
    body: {
      name: "Monthly",
      type: "subscription",
      subscriptionMonthlyAmount: PRICE / 100,
      billingInterval: "month",
    },
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  await env.runtime.db
    .update(schema.storefrontPlans)
    .set({
      trialDays: options.trialDays === undefined ? 7 : options.trialDays,
      trialRequiresPaymentMethod: options.requirePaymentMethod ?? true,
    })
    .where(eq(schema.storefrontPlans.publicId, planId));
  await ensureLiveLesson(env.runtime, productId);
  await dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: env.admin,
    body: { status: "published" },
  });
  return { productId, planId };
}

type Learner = Awaited<ReturnType<Env["signUp"]>>;

async function startCheckout(
  env: Env,
  product: { planId: string },
  learner: Learner,
  key: string,
  extra: Record<string, unknown> = {},
) {
  const checkout = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/learner/checkout",
    headers: { ...learner.headers, "idempotency-key": key },
    body: {
      planId: product.planId,
      returnUrl: "http://localhost:3000/checkout/complete",
      ...extra,
    },
  });
  return checkout;
}

/** Metadata the provider was asked to attach to the last checkout. */
function lastCheckoutCall(env: Env) {
  const call = [...calls]
    .reverse()
    .find(
      (candidate) =>
        candidate.url.endsWith("/checkout/sessions") ||
        candidate.url.endsWith("/v1/subscriptions"),
    );
  if (!call) throw new Error("no_checkout_call");
  if (env.providerName === "stripe") {
    const form = new URLSearchParams(call.body);
    const metadata: Record<string, string> = {};
    for (const [key, value] of form) {
      const match = /^metadata\[(.+)\]$/.exec(key);
      if (match) metadata[match[1]!] = value;
    }
    return { metadata, form, json: null as Record<string, unknown> | null };
  }
  const json = JSON.parse(call.body) as Record<string, unknown>;
  return { metadata: json.notes as Record<string, string>, form: null, json };
}

async function trialCheckout(env: Env, email = "trial@example.com") {
  const product = await trialProduct(env);
  const learner = await env.signUp(email);
  const checkout = await startCheckout(env, product, learner, `trial-${email}`);
  expect(checkout.status).toBe(201);
  const body = checkout.body as {
    id: string;
    status: string;
    checkoutData: { subscriptionId?: string } | null;
  };
  return {
    ...product,
    learner,
    checkoutId: body.id,
    razorpayId: body.checkoutData?.subscriptionId ?? null,
    ...lastCheckoutCall(env),
  };
}

async function attemptRow(env: Env, publicId: string) {
  return (
    await env.runtime.db
      .select()
      .from(schema.storefrontCheckoutAttempts)
      .where(eq(schema.storefrontCheckoutAttempts.publicId, publicId))
  )[0]!;
}

async function state(env: Env, productId: string) {
  const memberships = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, productId),
      ),
    );
  return {
    payments: await env.runtime.db.select().from(schema.storefrontPayments),
    invoices: await env.runtime.db.select().from(schema.storefrontInvoices),
    subscriptions: await env.runtime.db.select().from(schema.storefrontSubscriptions),
    usages: await env.runtime.db.select().from(schema.learnerTrialUsages),
    purchases: await env.runtime.db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.type, "purchased")),
    membership: memberships[0],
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
    current_period_end: TRIAL_END_SECONDS,
    trial_end: TRIAL_END_SECONDS,
    default_payment_method: "pm_card",
    metadata,
    ...extra,
  };
}

function stripeTrialStarted(metadata: Record<string, string>, id: string) {
  return stripeEvent(
    "customer.subscription.created",
    stripeSubscription(metadata, id, "trialing"),
  );
}

function stripeInvoice(
  metadata: Record<string, string>,
  input: { id: string; subscription: string; amount: number; reason: string },
) {
  return {
    id: input.id,
    object: "invoice",
    billing_reason: input.reason,
    status: "paid",
    amount_due: input.amount,
    amount_paid: input.amount,
    currency: "usd",
    customer: "cus_1",
    payment_intent: input.id.replace(/^in_/, "pi_"),
    subscription: input.subscription,
    subscription_details: { metadata },
    metadata: {},
  };
}

function stripeFirstCharge(metadata: Record<string, string>, subscription: string) {
  return stripeEvent(
    "invoice.paid",
    stripeInvoice(metadata, {
      id: "in_first",
      subscription,
      amount: PRICE,
      reason: "subscription_cycle",
    }),
  );
}

/** The notification claims made for trial emails, by key. */
async function trialNotifications(env: Env, prefix: "trial-started" | "trial-ended") {
  const rows = await env.runtime.db.select().from(schema.paymentNotifications);
  return rows.filter((row) => row.paymentPublicId.startsWith(`${prefix}:`));
}

function expectOk(response: { status: number }) {
  expect(response.status).toBe(200);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.serial("free trials: checkout start", () => {
  it("reserves the trial, sends it to the provider and records no pending invoice", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    expect(sale.form!.get("subscription_data[trial_period_days]")).toBe("7");
    expect(sale.metadata.courselit_trial_days).toBe("7");
    const attempt = await attemptRow(env, sale.checkoutId);
    expect(attempt).toMatchObject({
      status: "pending",
      trialDays: 7,
      trialEndsAt: COMPUTED_TRIAL_END,
      // The post-trial price: the first charge is checked against it.
      amountMinor: PRICE,
    });
    const current = await state(env, sale.productId);
    expect(current.invoices).toHaveLength(0);
    expect(current.usages).toMatchObject([
      {
        status: "reserved",
        storefrontCheckoutId: attempt.id,
        entityId: sale.productId,
      },
    ]);
    await env.runtime.close();
  });

  it("sells a normal paid checkout to a learner whose trial is used", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env);
    const learner = await env.signUp("used@example.com");
    await env.runtime.db.insert(schema.learnerTrialUsages).values({
      id: crypto.randomUUID(),
      schoolId: env.world.schoolA.id,
      schoolAccountId: learner.account.id,
      entityType: "product",
      entityId: product.productId,
      status: "used",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const checkout = await startCheckout(env, product, learner, "used-trial");
    expect(checkout.status).toBe(201);
    const { form } = lastCheckoutCall(env);
    expect(form!.get("subscription_data[trial_period_days]")).toBeNull();
    const attempt = await attemptRow(env, (checkout.body as { id: string }).id);
    expect(attempt).toMatchObject({ trialDays: null, trialEndsAt: null });
    const current = await state(env, product.productId);
    expect(current.invoices).toMatchObject([{ status: "pending" }]);
    expect(current.usages).toHaveLength(1);
    await env.runtime.close();
  });

  it("offers no trial with a discount code, or one the provider can't honour", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env);
    const coupon = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/coupons",
      headers: env.admin,
      body: { code: "TRIAL20", discountType: "percent", percentOff: 20 },
    });
    expect(coupon.status).toBe(201);
    const learner = await env.signUp("coupon@example.com");
    const checkout = await startCheckout(env, product, learner, "coupon-trial", {
      couponCode: "TRIAL20",
    });
    expect(checkout.status).toBe(201);
    expect(
      lastCheckoutCall(env).form!.get("subscription_data[trial_period_days]"),
    ).toBeNull();
    expect(await attemptRow(env, (checkout.body as { id: string }).id)).toMatchObject({
      trialDays: null,
    });
    expect((await state(env, product.productId)).usages).toHaveLength(0);
    await env.runtime.close();

    // Razorpay always needs a payment method for a trial.
    const razorpay = await setup("razorpay");
    const noCard = await trialProduct(razorpay, { requirePaymentMethod: false });
    const razorpayLearner = await razorpay.signUp("nocard@example.com");
    const started = await startCheckout(
      razorpay,
      noCard,
      razorpayLearner,
      "no-card-trial",
    );
    expect(started.status).toBe(201);
    expect(lastCheckoutCall(razorpay).json!.start_at).toBeUndefined();
    expect(
      await attemptRow(razorpay, (started.body as { id: string }).id),
    ).toMatchObject({
      trialDays: null,
    });
    await razorpay.runtime.close();
  });

  it("releases the reservation when the provider refuses the checkout", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env);
    const learner = await env.signUp("refused@example.com");
    refuseCheckouts = true;
    const checkout = await startCheckout(env, product, learner, "refused-trial");
    expect(checkout.status).toBe(409);
    const current = await state(env, product.productId);
    expect(current.usages).toMatchObject([{ status: "released" }]);
    await env.runtime.close();
  });

  it("releases the reservation when the checkout session expires", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env);
    const learner = await env.signUp("session@example.com");
    async function openSession() {
      const created = await dispatch(env.runtime, {
        method: "POST",
        path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
        headers: { host: "courselit-api:4000" },
        body: { productId: product.productId, planId: product.planId },
      });
      expect(created.status).toBe(201);
      const sessionId = (created.body as { id: string }).id;
      const started = await dispatch(env.runtime, {
        method: "POST",
        path: `/v1/learner/checkout-sessions/${sessionId}/checkout`,
        headers: learner.headers,
        body: { returnUrl: "http://localhost:3000/checkout" },
      });
      expect(started.status).toBe(201);
      return { sessionId, checkoutId: (started.body as { id: string }).id };
    }
    const first = await openSession();
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ expiresAt: new Date(NOW.getTime() - 1000) });
    const expired = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${first.sessionId}`,
      headers: learner.headers,
    });
    // The learner may still be paying at the provider, so the session they
    // come back to shows the payment's status rather than "expired" (#1202).
    expect(expired.status).toBe(200);
    expect(expired.body).toMatchObject({
      status: "open",
      checkoutId: first.checkoutId,
      checkoutStatus: "pending",
    });
    expect((await state(env, product.productId)).usages).toMatchObject([
      { status: "released" },
    ]);

    // Expired sessions swept when another session opens release theirs too.
    const second = await openSession();
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ expiresAt: new Date(NOW.getTime() - 1000) });
    await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
      headers: { host: "courselit-api:4000" },
      body: { productId: product.productId, planId: product.planId },
    });
    const usages = (await state(env, product.productId)).usages;
    expect(usages).toHaveLength(2);
    expect(usages.every((usage) => usage.status === "released")).toBe(true);
    expect(second.checkoutId).not.toBe(first.checkoutId);
    // The sweep keeps sessions whose payment started, so the learner can
    // still see the result.
    const swept = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${second.sessionId}`,
      headers: learner.headers,
    });
    expect(swept.status).toBe(200);
    expect(swept.body).toMatchObject({ status: "expired", checkoutStatus: "pending" });
    // Past the retention, a payment that never finished no longer holds the
    // learner on the session: it reads as expired, so they can start again.
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ expiresAt: new Date(NOW.getTime() - 25 * 60 * 60 * 1000) })
      .where(eq(schema.storefrontCheckoutSessions.publicId, second.sessionId));
    const stale = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${second.sessionId}`,
      headers: learner.headers,
    });
    expect(stale.status).toBe(404);

    // A session whose trial started is completed, and never expires it.
    const third = await openSession();
    const metadata = lastCheckoutCall(env).metadata;
    expectOk(await env.deliver(stripeTrialStarted(metadata, "sub_session")));
    const completed = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${third.sessionId}`,
      headers: learner.headers,
    });
    expect(completed.body).toMatchObject({
      status: "completed",
      checkoutStatus: "trial_started",
    });
    // Starting it again returns the started trial and keeps it completed.
    const restarted = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${third.sessionId}/checkout`,
      headers: learner.headers,
      body: { returnUrl: "http://localhost:3000/checkout" },
    });
    expect(restarted.body).toMatchObject({
      id: third.checkoutId,
      status: "trial_started",
    });
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ expiresAt: new Date(NOW.getTime() - 1000) });
    const later = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${third.sessionId}`,
      headers: learner.headers,
    });
    expect(later.status).toBe(200);
    expect(
      (await state(env, product.productId)).usages.filter((u) => u.status === "used"),
    ).toHaveLength(1);
    await env.runtime.close();
  });
});

describe.serial("free trials: Stripe lifecycle", () => {
  it("starts the trial once without a charge, retries early events, and converts", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    const subscriptionId = "sub_trial";

    // The $0 checkout completion isn't a payment, and isn't retried.
    expectOk(
      await env.deliver(
        stripeEvent("checkout.session.completed", {
          id: "cs_trial",
          object: "checkout.session",
          mode: "subscription",
          status: "complete",
          payment_status: "paid",
          amount_total: 0,
          currency: "usd",
          subscription: subscriptionId,
          metadata: sale.metadata,
        }),
      ),
    );

    // Stripe's trialing `updated` arrives before `created`: retried, not applied.
    const early = stripeEvent(
      "customer.subscription.updated",
      stripeSubscription(sale.metadata, subscriptionId, "trialing"),
    );
    expect((await env.deliver(early)).status).toBe(400);
    let current = await state(env, sale.productId);
    expect(current.subscriptions).toHaveLength(0);
    expect(current.membership?.status).toBe("pending");

    const started = await env.deliver(
      stripeTrialStarted(sale.metadata, subscriptionId),
    );
    expect(started).toMatchObject({ status: 200, body: { status: "processed" } });
    const attempt = await attemptRow(env, sale.checkoutId);
    expect(attempt).toMatchObject({ status: "trial_started", trialEndsAt: TRIAL_END });
    current = await state(env, sale.productId);
    expect(current.subscriptions).toMatchObject([
      {
        providerSubscriptionId: subscriptionId,
        status: "active",
        trialEndsAt: TRIAL_END,
        trialConvertedAt: null,
      },
    ]);
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionId,
      subscriptionMethod: "stripe",
      sessionId: sale.checkoutId,
    });
    expect(attempt.membershipId).toBe(current.membership!.id);
    expect(current.usages).toMatchObject([{ status: "used" }]);
    expect(current.payments).toHaveLength(0);
    expect(current.invoices).toHaveLength(0);
    expect(current.purchases).toHaveLength(0);

    expect(await trialNotifications(env, "trial-started")).toMatchObject([
      { paymentPublicId: `trial-started:${attempt.id}` },
    ]);

    // A repeat (new event id) changes nothing.
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, subscriptionId)));
    expect((await state(env, sale.productId)).subscriptions).toHaveLength(1);

    // The retried early event now applies, and the $0 trial invoice is ignored.
    expectOk(await env.deliver(early));
    expectOk(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(sale.metadata, {
            id: "in_trial",
            subscription: subscriptionId,
            amount: 0,
            reason: "subscription_create",
          }),
        ),
      ),
    );
    expect((await state(env, sale.productId)).payments).toHaveLength(0);

    // The first charge converts the trial through the first-payment path.
    expectOk(await env.deliver(stripeFirstCharge(sale.metadata, subscriptionId)));
    const converted = await attemptRow(env, sale.checkoutId);
    expect(converted).toMatchObject({ status: "paid", completedAt: NOW });
    current = await state(env, sale.productId);
    expect(current.payments).toMatchObject([
      { amountMinor: PRICE, status: "succeeded" },
    ]);
    expect(current.invoices).toMatchObject([{ status: "paid", amountMinor: PRICE }]);
    expect(current.purchases).toHaveLength(1);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      trialConvertedAt: NOW,
    });
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("doesn't change another checkout's subscription when a trial start names it", async () => {
    const env = await setup("stripe");
    const first = await trialCheckout(env);
    expectOk(await env.deliver(stripeTrialStarted(first.metadata, "sub_first")));
    const before = (await state(env, first.productId)).subscriptions[0];

    const learner = await env.signUp("second@example.com");
    const started = await startCheckout(env, first, learner, "second-trial");
    expect(started.status).toBe(201);
    const second = lastCheckoutCall(env);
    const wrong = await env.deliver(
      stripeEvent(
        "customer.subscription.created",
        stripeSubscription(second.metadata, "sub_first", "trialing", {
          trial_end: TRIAL_END_SECONDS + 365 * 86_400,
        }),
      ),
    );
    expect(wrong.status).toBe(400);
    expect((await state(env, first.productId)).subscriptions).toEqual([before!]);
    const [membership] = await env.runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.schoolAccountId, learner.account.id));
    expect(membership?.status).toBe("pending");
    const checkoutId = (started.body as { id: string }).id;
    expect((await attemptRow(env, checkoutId)).status).toBe("pending");
    await env.runtime.close();
  });

  it("refuses a first charge whose amount isn't the post-trial price", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_amount")));
    const wrong = stripeEvent(
      "invoice.paid",
      stripeInvoice(sale.metadata, {
        id: "in_wrong",
        subscription: "sub_amount",
        amount: PRICE - 1,
        reason: "subscription_cycle",
      }),
    );
    expect((await env.deliver(wrong)).status).toBe(400);
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("trial_started");
    await env.runtime.close();
  });

  it("handles a failed first charge like a failed renewal and recovers", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    const subscriptionId = "sub_failing";
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, subscriptionId)));

    // The failed charge itself never goes through the attempt's revoke path.
    expectOk(
      await env.deliver(
        stripeEvent("invoice.payment_failed", {
          ...stripeInvoice(sale.metadata, {
            id: "in_failed",
            subscription: subscriptionId,
            amount: PRICE,
            reason: "subscription_cycle",
          }),
          status: "open",
          amount_paid: 0,
        }),
      ),
    );
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("trial_started");
    expect((await state(env, sale.productId)).membership?.status).toBe("active");

    expectOk(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(sale.metadata, subscriptionId, "past_due"),
        ),
      ),
    );
    let current = await state(env, sale.productId);
    expect(current.subscriptions[0]?.status).toBe("past_due");
    expect(current.membership?.status).toBe("payment_failed");
    expect(subscriptionCalls()).toHaveLength(0);

    // A retry succeeds: access comes back and the trial converts.
    expectOk(await env.deliver(stripeFirstCharge(sale.metadata, subscriptionId)));
    current = await state(env, sale.productId);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      trialConvertedAt: NOW,
    });
    expect(current.membership?.status).toBe("active");
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("paid");
    await env.runtime.close();
  });

  it("ends access when Stripe cancels a trial that had no card", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_nocard")));
    expectOk(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(sale.metadata, "sub_nocard", "canceled"),
        ),
      ),
    );
    const current = await state(env, sale.productId);
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    expect(current.membership?.status).toBe("expired");
    // The trial stays used.
    expect(current.usages).toMatchObject([{ status: "used" }]);
    expect(await trialNotifications(env, "trial-ended")).toMatchObject([
      { paymentPublicId: `trial-ended:${current.subscriptions[0]!.id}` },
    ]);
    await env.runtime.close();
  });

  it("keeps access until the trial ends when the learner cancels, and lets admins remove it at once", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_cancel")));
    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(cancelled.status).toBe(200);
    // Not the period end Stripe reported: the trial end.
    expect(cancelled.body).toMatchObject({
      status: "cancelling",
      accessUntil: TRIAL_END.toISOString(),
    });
    const [call] = subscriptionCalls();
    expect(call?.method).toBe("POST");
    expect(new URLSearchParams(call!.body).get("cancel_at_period_end")).toBe("true");
    let current = await state(env, sale.productId);
    expect(current.subscriptions[0]).toMatchObject({
      cancelAt: TRIAL_END,
      cancelAtPeriodEnd: true,
    });

    // An early end from the provider doesn't take the rest of the trial.
    expectOk(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(sale.metadata, "sub_cancel", "canceled"),
        ),
      ),
    );
    current = await state(env, sale.productId);
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    expect(current.membership?.status).toBe("active");
    expect(await trialNotifications(env, "trial-ended")).toHaveLength(0);

    // Reopening checkout during the trial keeps access and starts nothing.
    const callsBefore = calls.length;
    const reopened = await startCheckout(env, sale, sale.learner, "reopen-trial");
    expect(reopened.status).toBe(409);
    expect(reopened.body).toMatchObject({ details: { reason: "already_member" } });
    expect(calls.length).toBe(callsBefore);
    expect((await state(env, sale.productId)).membership?.status).toBe("active");

    // The admin removing the learner revokes at once.
    const customers = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/products/${sale.productId}/customers`,
      headers: env.admin,
    });
    const customerId = (customers.body as { items: Array<{ id: string }> }).items[0]!
      .id;
    const removed = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/customers/${customerId}/remove-access`,
      headers: env.admin,
      body: {},
    });
    expect(removed.status).toBe(200);
    expect((await state(env, sale.productId)).membership?.status).toBe("expired");
    await env.runtime.close();
  });

  it("cancels an admin-removed trial at the provider immediately", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_removed")));
    const customers = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/products/${sale.productId}/customers`,
      headers: env.admin,
    });
    const customerId = (customers.body as { items: Array<{ id: string }> }).items[0]!
      .id;
    const removed = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${sale.productId}/customers/${customerId}/remove-access`,
      headers: env.admin,
      body: {},
    });
    expect(removed.status).toBe(200);
    expect(subscriptionCalls()).toMatchObject([
      { method: "DELETE", url: "https://api.stripe.com/v1/subscriptions/sub_removed" },
    ]);
    const current = await state(env, sale.productId);
    expect(current.membership?.status).toBe("expired");
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    await env.runtime.close();
  });

  it("gives the trial to the first tab that starts it and cancels the other, uncharged", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env);
    const learner = await env.signUp("tabs@example.com");
    const first = await startCheckout(env, product, learner, "tab-1");
    const firstMetadata = lastCheckoutCall(env).metadata;
    const second = await startCheckout(env, product, learner, "tab-2");
    const secondMetadata = lastCheckoutCall(env).metadata;
    const firstId = (first.body as { id: string }).id;
    const secondId = (second.body as { id: string }).id;
    // The newer attempt took over the reservation.
    const firstAttempt = await attemptRow(env, firstId);
    const secondAttempt = await attemptRow(env, secondId);
    expect((await state(env, product.productId)).usages).toMatchObject([
      { status: "reserved", storefrontCheckoutId: secondAttempt.id },
    ]);

    // The learner completes the first tab: its trial starts first and wins.
    expectOk(await env.deliver(stripeTrialStarted(firstMetadata, "sub_tab_1")));
    expect((await attemptRow(env, firstId)).status).toBe("trial_started");
    let current = await state(env, product.productId);
    expect(current.usages).toMatchObject([
      { status: "used", storefrontCheckoutId: firstAttempt.id },
    ]);
    expect(current.membership?.status).toBe("active");
    expect(subscriptionCalls()).toHaveLength(0);

    // The second tab completes too: the trial is used, so it's cancelled.
    expectOk(await env.deliver(stripeTrialStarted(secondMetadata, "sub_tab_2")));
    expect((await attemptRow(env, secondId)).status).toBe("cancelled");
    expect(subscriptionCalls()).toMatchObject([
      { method: "DELETE", url: "https://api.stripe.com/v1/subscriptions/sub_tab_2" },
    ]);
    current = await state(env, product.productId);
    expect(current.subscriptions.map((row) => row.providerSubscriptionId)).toEqual([
      "sub_tab_1",
    ]);
    expect(current.membership).toMatchObject({ status: "active", sessionId: firstId });

    // Stripe confirms the cancel; nothing is recorded for that attempt.
    expectOk(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(secondMetadata, "sub_tab_2", "canceled"),
        ),
      ),
    );
    current = await state(env, product.productId);
    expect(current.subscriptions).toHaveLength(1);
    expect(current.membership?.status).toBe("active");
    expect(await trialNotifications(env, "trial-started")).toHaveLength(1);
    await env.runtime.close();
  });

  it("stops waiting for a trial start after a day", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    const updated = stripeEvent(
      "customer.subscription.updated",
      stripeSubscription(sale.metadata, "sub_never_started", "active"),
    );
    expect((await env.deliver(updated)).status).toBe(400);
    await env.runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({ createdAt: new Date(NOW.getTime() - 24 * 3600 * 1000) })
      .where(eq(schema.storefrontCheckoutAttempts.publicId, sale.checkoutId));
    // Processed like a normal checkout's event: the subscription is recorded.
    expectOk(await env.deliver(updated));
    let current = await state(env, sale.productId);
    expect(current.subscriptions).toMatchObject([
      {
        providerSubscriptionId: "sub_never_started",
        status: "active",
        trialEndsAt: null,
      },
    ]);

    // The trial start still counts if it turns up after all.
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_never_started")));
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("trial_started");
    current = await state(env, sale.productId);
    expect(current.subscriptions).toMatchObject([{ trialEndsAt: TRIAL_END }]);
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("still starts a trial whose reservation was released by an expired session", async () => {
    const env = await setup("stripe");
    const sale = await trialCheckout(env);
    await env.runtime.db.update(schema.learnerTrialUsages).set({ status: "released" });
    expectOk(await env.deliver(stripeTrialStarted(sale.metadata, "sub_slow")));
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("trial_started");
    const current = await state(env, sale.productId);
    expect(current.usages.filter((usage) => usage.status === "used")).toHaveLength(1);
    expect(subscriptionCalls()).toHaveLength(0);
    await env.runtime.close();
  });

  it("ignores a trial start for a checkout that didn't offer one", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env, { trialDays: null });
    const learner = await env.signUp("plain@example.com");
    const checkout = await startCheckout(env, product, learner, "plain");
    const metadata = { ...lastCheckoutCall(env).metadata, courselit_trial_days: "7" };
    expect(await env.deliver(stripeTrialStarted(metadata, "sub_plain"))).toMatchObject({
      status: 200,
      body: { status: "ignored" },
    });
    expect((await attemptRow(env, (checkout.body as { id: string }).id)).status).toBe(
      "pending",
    );
    expect((await state(env, product.productId)).subscriptions).toHaveLength(0);
    await env.runtime.close();
  });
});

describe.serial("free trials: Razorpay lifecycle", () => {
  function authenticated(sale: {
    razorpayId: string | null;
    metadata: Record<string, string>;
  }) {
    return razorpayEvent("subscription.authenticated", {
      subscription: {
        entity: {
          id: sale.razorpayId,
          entity: "subscription",
          status: "authenticated",
          start_at: TRIAL_END_SECONDS,
          current_end: null,
          notes: sale.metadata,
        },
      },
    });
  }

  it("starts the trial on authentication and converts on the first charge", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    expect(typeof sale.json!.start_at).toBe("number");
    expect(sale.metadata.courselit_trial_days).toBe("7");

    // An early subscription event for the pending trial is retried.
    const early = razorpayEvent("subscription.halted", {
      subscription: {
        entity: { id: sale.razorpayId, status: "halted", notes: sale.metadata },
      },
    });
    expect((await env.deliver(early)).status).toBe(400);
    const charge = razorpayEvent("subscription.charged", {
      subscription: {
        entity: {
          id: sale.razorpayId,
          status: "active",
          notes: sale.metadata,
          current_end: PERIOD_END_SECONDS,
        },
      },
      payment: {
        entity: {
          id: "pay_first",
          amount: PRICE,
          currency: "USD",
          invoice_id: "inv_first",
        },
      },
    });

    expectOk(await env.deliver(authenticated(sale)));
    let current = await state(env, sale.productId);
    expect(current.subscriptions).toMatchObject([
      {
        providerSubscriptionId: sale.razorpayId,
        trialEndsAt: TRIAL_END,
        status: "active",
      },
    ]);
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionMethod: "razorpay",
    });
    expect(current.payments).toHaveLength(0);

    expectOk(await env.deliver(charge));
    current = await state(env, sale.productId);
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("paid");
    expect(current.payments).toHaveLength(1);
    expect(current.invoices).toMatchObject([
      { status: "paid", providerInvoiceId: "inv_first" },
    ]);
    expect(current.subscriptions[0]?.trialConvertedAt).toEqual(NOW);
    await env.runtime.close();
  });

  it("treats a charge before the trial started as a normal first payment", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    // Razorpay charged the full price instead of starting the trial.
    expectOk(
      await env.deliver(
        razorpayEvent("subscription.charged", {
          subscription: {
            entity: {
              id: sale.razorpayId,
              status: "active",
              notes: sale.metadata,
              current_end: PERIOD_END_SECONDS,
            },
          },
          payment: {
            entity: {
              id: "pay_charged",
              amount: PRICE,
              currency: "USD",
              invoice_id: "inv_charged",
            },
          },
        }),
      ),
    );
    const attempt = await attemptRow(env, sale.checkoutId);
    expect(attempt).toMatchObject({
      status: "paid",
      trialDays: null,
      trialEndsAt: null,
    });
    let current = await state(env, sale.productId);
    expect(current.payments).toMatchObject([
      { amountMinor: PRICE, status: "succeeded" },
    ]);
    expect(current.invoices).toMatchObject([
      { status: "paid", providerInvoiceId: "inv_charged" },
    ]);
    expect(current.subscriptions).toMatchObject([
      { providerSubscriptionId: sale.razorpayId, trialEndsAt: null },
    ]);
    expect(current.membership?.status).toBe("active");
    expect(current.usages).toMatchObject([{ status: "released" }]);

    // A late trial start for the paid attempt changes nothing.
    expect(await env.deliver(authenticated(sale))).toMatchObject({
      status: 200,
      body: { status: "ignored" },
    });
    expect((await attemptRow(env, sale.checkoutId)).status).toBe("paid");
    current = await state(env, sale.productId);
    expect(current.subscriptions[0]?.trialEndsAt).toBeNull();
    expect(current.usages).toMatchObject([{ status: "released" }]);
    expect(await trialNotifications(env, "trial-started")).toHaveLength(0);
    expect(subscriptionCalls()).toHaveLength(0);
    await env.runtime.close();
  });

  it("keeps access after a learner cancels, though Razorpay cancels at once", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(authenticated(sale)));
    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({
      status: "cancelling",
      accessUntil: TRIAL_END.toISOString(),
    });
    expect(subscriptionCalls()[0]?.url).toBe(
      `https://api.razorpay.com/v1/subscriptions/${sale.razorpayId}/cancel`,
    );

    expectOk(
      await env.deliver(
        razorpayEvent("subscription.cancelled", {
          subscription: {
            entity: { id: sale.razorpayId, status: "cancelled", notes: sale.metadata },
          },
        }),
      ),
    );
    let current = await state(env, sale.productId);
    expect(current.subscriptions[0]).toMatchObject({
      status: "cancelled",
      cancelAt: TRIAL_END,
    });
    expect(current.membership?.status).toBe("active");

    // Reopening checkout doesn't ask Razorpay (which says cancelled) and
    // keeps the rest of the trial.
    const callsBefore = calls.length;
    const reopened = await startCheckout(env, sale, sale.learner, "reopen-razorpay");
    expect(reopened.body).toMatchObject({ details: { reason: "already_member" } });
    expect(calls.length).toBe(callsBefore);
    current = await state(env, sale.productId);
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("keeps access when Razorpay's cancelled webhook arrives before the cancel call returns", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(authenticated(sale)));
    let webhookStatus = 0;
    duringCall = async (call) => {
      if (!call.url.endsWith("/cancel")) return;
      duringCall = null;
      // `cancelAt` is already recorded, so the webhook keeps the access.
      const [row] = await env.runtime.db.select().from(schema.storefrontSubscriptions);
      expect(row).toMatchObject({ cancelAt: TRIAL_END, cancelAtPeriodEnd: true });
      webhookStatus = (
        await env.deliver(
          razorpayEvent("subscription.cancelled", {
            subscription: {
              entity: {
                id: sale.razorpayId,
                status: "cancelled",
                notes: sale.metadata,
              },
            },
          }),
        )
      ).status;
    };
    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(webhookStatus).toBe(200);
    expect(cancelled.status).toBe(200);
    const current = await state(env, sale.productId);
    expect(current.subscriptions[0]).toMatchObject({
      status: "cancelled",
      cancelAt: TRIAL_END,
    });
    expect(current.membership?.status).toBe("active");
    expect(await trialNotifications(env, "trial-ended")).toHaveLength(0);
    await env.runtime.close();
  });

  it("puts the trial back as it was when the provider's cancel fails", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(authenticated(sale)));
    failingUrl = /\/cancel$/;
    const cancelled = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/products/${sale.productId}/subscription/cancel`,
      headers: sale.learner.headers,
      body: {},
    });
    expect(cancelled.status).toBe(409);
    expect(cancelled.body).toMatchObject({
      details: { reason: "provider_unavailable" },
    });
    const current = await state(env, sale.productId);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      cancelAt: null,
      cancelAtPeriodEnd: false,
    });
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("ends access when every retry of the first charge fails", async () => {
    const env = await setup("razorpay");
    const sale = await trialCheckout(env);
    expectOk(await env.deliver(authenticated(sale)));
    expectOk(
      await env.deliver(
        razorpayEvent("subscription.halted", {
          subscription: {
            entity: { id: sale.razorpayId, status: "halted", notes: sale.metadata },
          },
        }),
      ),
    );
    const current = await state(env, sale.productId);
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    expect(current.membership?.status).toBe("expired");
    await env.runtime.close();
  });
});

describe.serial("renewal recovery", () => {
  it("sets a past-due product subscription back to active when a retry succeeds", async () => {
    const env = await setup("stripe");
    const product = await trialProduct(env, { trialDays: null });
    const learner = await env.signUp("renewal@example.com");
    const checkout = await startCheckout(env, product, learner, "renewal");
    expect(checkout.status).toBe(201);
    const { metadata } = lastCheckoutCall(env);
    expectOk(
      await env.deliver(
        stripeEvent("checkout.session.completed", {
          id: "cs_renewal",
          object: "checkout.session",
          mode: "subscription",
          status: "complete",
          payment_status: "paid",
          amount_total: PRICE,
          currency: "usd",
          subscription: "sub_renewal",
          invoice: "in_renewal_1",
          metadata,
        }),
      ),
    );
    expectOk(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(metadata, "sub_renewal", "past_due", { trial_end: null }),
        ),
      ),
    );
    let current = await state(env, product.productId);
    expect(current.subscriptions[0]?.status).toBe("past_due");
    expect(current.membership?.status).toBe("payment_failed");
    expectOk(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(metadata, {
            id: "in_renewal_2",
            subscription: "sub_renewal",
            amount: PRICE,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    current = await state(env, product.productId);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      trialConvertedAt: null,
    });
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });
});
