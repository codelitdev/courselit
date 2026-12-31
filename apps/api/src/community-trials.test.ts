// Free trials on community subscription plans: checkout start, the trial start,
// conversion, ordering, cancelling and the provider ending a trial. Provider
// webhooks go through the real Stripe and Razorpay classes (signatures and
// event mapping) and the public webhook endpoint. See
// docs/trial-period-during-checkouts.md.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { ActivityType } from "./activities.js";
import * as schema from "./db/schema/index.js";
import { type PaymentProvider, paymentProviderFromSettings } from "./payments.js";
import { createPgliteRuntime } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const NOW = new Date("2026-03-05T00:00:00.000Z");
const DAY = 86_400_000;
const TRIAL_END = new Date(NOW.getTime() + 7 * DAY);
const TRIAL_END_SECONDS = Math.floor(TRIAL_END.getTime() / 1000);
const PERIOD_END_SECONDS = TRIAL_END_SECONDS + 30 * 86_400;
const AMOUNT = 1000;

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

function settableClock(start: Date): Clock & { set(at: Date): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(value: Date) {
      at = new Date(value);
    },
  };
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

function providerResponse(method: string, url: string, body: string): Response {
  const n = calls.length;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (url === "https://api.stripe.com/v1/checkout/sessions") {
    if (refuseCheckouts) return json({ error: { message: "Invalid API Key" } }, 401);
    return json({
      id: `cs_test_${n}`,
      url: `https://checkout.stripe.test/cs_test_${n}`,
    });
  }
  if (url.startsWith("https://api.stripe.com/v1/invoice_payments?")) {
    const invoice = new URL(url).searchParams.get("invoice") ?? "";
    return json({
      object: "list",
      data: [
        {
          object: "invoice_payment",
          invoice,
          status: "paid",
          payment: {
            type: "payment_intent",
            payment_intent: invoice.replace(/^in_/, "pi_"),
          },
        },
      ],
    });
  }
  if (url.startsWith("https://api.stripe.com/v1/subscriptions/")) {
    const id = decodeURIComponent(url.split("/").pop()!);
    if (method === "POST") {
      // A trialing subscription set to cancel ends at its trial end.
      return json({
        id,
        object: "subscription",
        status: "trialing",
        cancel_at_period_end: true,
        cancel_at: TRIAL_END_SECONDS,
        current_period_end: TRIAL_END_SECONDS,
      });
    }
    return json({
      id,
      object: "subscription",
      status:
        method === "DELETE" ? "canceled" : (reportedStatuses.get(id) ?? "trialing"),
    });
  }
  if (url === "https://api.razorpay.com/v1/plans") return json({ id: `plan_rzp_${n}` });
  if (url === "https://api.razorpay.com/v1/subscriptions")
    return json({ id: `sub_rzp_${n}` });
  if (url.startsWith("https://api.razorpay.com/v1/subscriptions/")) {
    const id = url.split("/")[5];
    // Razorpay refuses a cycle-end cancel before the first charge.
    if (url.endsWith("/cancel") && JSON.parse(body).cancel_at_cycle_end === 1) {
      return json({ error: { description: "no billing cycle is going on" } }, 400);
    }
    if (url.endsWith("/cancel")) return json({ id, status: "cancelled" });
    return json({ id, status: "authenticated", notes: { courselit_trial_days: "7" } });
  }
  return json({});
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
    if (
      !url.startsWith("https://api.stripe.com/") &&
      !url.startsWith("https://api.razorpay.com/")
    ) {
      return originalFetch(input, init);
    }
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    const call = { method, url, body };
    calls.push(call);
    if (duringCall) await duringCall(call);
    if (failingUrl?.test(url)) {
      return new Response(JSON.stringify({ error: { description: "unavailable" } }), {
        status: 503,
      });
    }
    return providerResponse(method, url, body);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function subscriptionCalls(id: string) {
  return calls.filter((call) => call.url.includes(`/v1/subscriptions/${id}`));
}

// ---------------------------------------------------------------------------
// Signed webhooks.
// ---------------------------------------------------------------------------

function hmac(secret: string, value: string) {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

let eventSequence = 0;

function stripeEvent(type: string, object: Record<string, unknown>, id?: string) {
  return {
    id: id ?? `evt_${++eventSequence}`,
    object: "event",
    api_version: "2024-06-20",
    created: Math.floor(NOW.getTime() / 1000),
    type,
    data: { object },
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
    trial_end: TRIAL_END_SECONDS,
    current_period_end: TRIAL_END_SECONDS,
    default_payment_method: "pm_card",
    metadata,
    ...extra,
  };
}

function stripeInvoice(
  metadata: Record<string, string>,
  input: {
    id: string;
    subscription: string;
    amount: number;
    reason: string;
    status?: string;
  },
) {
  return {
    id: input.id,
    object: "invoice",
    billing_reason: input.reason,
    status: input.status ?? "paid",
    paid: input.status !== "open",
    amount_due: input.amount,
    amount_paid: input.status === "open" ? 0 : input.amount,
    currency: "usd",
    customer: "cus_1",
    // As Stripe sends it: the invoice charged when a trial ends bills the
    // trial's period, so its period_end is the trial end, not the next renewal.
    period_start: TRIAL_END_SECONDS - 7 * 86_400,
    period_end: TRIAL_END_SECONDS,
    payment_intent: input.id.replace(/^in_/, "pi_"),
    subscription: input.subscription,
    subscription_details: { metadata },
    metadata: {},
  };
}

function razorpaySubscriptionEvent(
  event: string,
  metadata: Record<string, string>,
  id: string,
  status: string,
  payment?: Record<string, unknown>,
) {
  return {
    entity: "event",
    event,
    created_at: Math.floor(NOW.getTime() / 1000) + ++eventSequence,
    payload: {
      subscription: {
        entity: {
          id,
          entity: "subscription",
          status,
          start_at: TRIAL_END_SECONDS,
          current_end: status === "active" ? PERIOD_END_SECONDS : null,
          notes: metadata,
        },
      },
      ...(payment
        ? { payment: { entity: { entity: "payment", currency: "USD", ...payment } } }
        : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// World.
// ---------------------------------------------------------------------------

type Env = Awaited<ReturnType<typeof setup>>;

async function setup(
  providerName: ProviderName,
  plan: { trialDays?: number | null; trialRequiresPaymentMethod?: boolean } = {},
) {
  const clock = settableClock(NOW);
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: realProvider(providerName),
  });
  const world = await seedWorld(runtime, clock);
  const admin = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const created = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${community!.publicId}/plans`,
    headers: admin,
    body: {
      name: "Monthly",
      type: "subscription",
      subscriptionMonthlyAmount: 10,
      billingInterval: "month",
    },
  });
  expect(created.status).toBe(201);
  const planId = (created.body as { id: string }).id;
  // No plan can be given a trial through the API yet (Phase 3).
  await runtime.db
    .update(schema.storefrontPlans)
    .set({
      trialDays: plan.trialDays === undefined ? 7 : plan.trialDays,
      trialRequiresPaymentMethod: plan.trialRequiresPaymentMethod ?? true,
    })
    .where(eq(schema.storefrontPlans.publicId, planId));

  async function deliver(event: unknown, razorpayEventId?: string) {
    const rawBody = JSON.stringify(event);
    const seconds = Math.floor(clock.now().getTime() / 1000);
    const headers: Record<string, string> =
      providerName === "stripe"
        ? {
            "stripe-signature": `t=${seconds},v1=${hmac(STRIPE_WEBHOOK_SECRET, `${seconds}.${rawBody}`)}`,
          }
        : {
            "x-razorpay-event-id": razorpayEventId ?? `evt_rzp_${++eventSequence}`,
            "x-razorpay-signature": hmac(RAZORPAY_WEBHOOK_SECRET, rawBody),
          };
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
      email,
      headers: { cookie, "x-school-id": world.schoolA.publicId },
      account: account!,
    };
  }

  return {
    clock,
    runtime,
    world,
    admin,
    deliver,
    signUp,
    providerName,
    communityId: community!.publicId,
    communityInternalId: community!.id,
    planId,
  };
}

type Learner = Awaited<ReturnType<Env["signUp"]>>;

/** Metadata (Stripe) or notes (Razorpay) the provider was asked to attach. */
function checkoutMetadata(env: Env): Record<string, string> {
  const call = [...calls]
    .reverse()
    .find(
      (candidate) =>
        candidate.url.endsWith("/checkout/sessions") ||
        candidate.url.endsWith("/v1/subscriptions"),
    );
  if (!call) throw new Error("no_checkout_call");
  if (env.providerName === "stripe") {
    const result: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(call.body)) {
      const match = /^metadata\[(.+)\]$/.exec(key);
      if (match) result[match[1]!] = value;
    }
    return result;
  }
  return (JSON.parse(call.body) as { notes: Record<string, string> }).notes;
}

function checkoutCall() {
  return [...calls]
    .reverse()
    .find(
      (call) =>
        call.url.endsWith("/checkout/sessions") ||
        call.url.endsWith("/v1/subscriptions"),
    )!;
}

async function startCheckout(
  env: Env,
  learner: Learner,
  key = `join-${learner.email}`,
) {
  const response = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${env.communityId}/checkout`,
    headers: { ...learner.headers, "idempotency-key": key },
    body: {
      planId: env.planId,
      joiningReason: "Learning",
      returnUrl: "http://localhost:3000/community/checkout/complete",
    },
  });
  return {
    response,
    checkoutId: (response.body as { id?: string }).id ?? "",
    subscriptionId:
      (response.body as { checkoutData?: { subscriptionId?: string } | null })
        .checkoutData?.subscriptionId ?? null,
    metadata: response.status === 201 ? checkoutMetadata(env) : {},
  };
}

async function state(env: Env, learner: Learner) {
  const attempts = await env.runtime.db
    .select()
    .from(schema.communityCheckoutAttempts)
    .where(eq(schema.communityCheckoutAttempts.schoolAccountId, learner.account.id));
  const [membership] = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, env.communityId),
        eq(schema.learnerMemberships.schoolAccountId, learner.account.id),
      ),
    );
  const included = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.isIncludedInPlan, true),
        eq(schema.learnerMemberships.schoolAccountId, learner.account.id),
      ),
    );
  return {
    attempts,
    attempt: attempts[0],
    membership,
    included,
    subscriptions: await env.runtime.db.select().from(schema.communitySubscriptions),
    payments: await env.runtime.db.select().from(schema.communityPayments),
    invoices: await env.runtime.db.select().from(schema.communityInvoices),
    usages: await env.runtime.db
      .select()
      .from(schema.learnerTrialUsages)
      .where(eq(schema.learnerTrialUsages.schoolAccountId, learner.account.id)),
    purchases: await env.runtime.db
      .select()
      .from(schema.activities)
      .where(
        and(
          eq(schema.activities.type, ActivityType.PURCHASED),
          eq(schema.activities.actorId, learner.account.id),
        ),
      ),
  };
}

async function emailKeys(env: Env, email: string) {
  const jobs = await env.runtime.db.select().from(schema.integrationOutboxJobs);
  return jobs
    .map((job) => job.payload as SendSchoolEmailPayload)
    .filter((payload) => payload?.to === email)
    .map((payload) => payload.idempotencyKey);
}

/** Includes every published product in the plan, with one published product. */
async function includeAProduct(env: Env) {
  const product = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: env.admin,
    body: { title: "Bonus course" },
  });
  expect(product.status).toBe(201);
  const productId = (product.body as { id: string }).id;
  await env.runtime.db
    .update(schema.products)
    .set({ status: "published" })
    .where(eq(schema.products.publicId, productId));
  await env.runtime.db
    .update(schema.storefrontPlans)
    .set({ includesAllProducts: true })
    .where(eq(schema.storefrontPlans.publicId, env.planId));
  return productId;
}

function expectProcessed(response: { status: number; body?: unknown }) {
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ received: true });
}

/** Starts a Stripe trial checkout and its trial. */
async function stripeTrial(env: Env, learner: Learner, subscriptionId = "sub_trial") {
  const checkout = await startCheckout(env, learner);
  expect(checkout.response.status).toBe(201);
  expectProcessed(
    await env.deliver(
      stripeEvent(
        "customer.subscription.created",
        stripeSubscription(checkout.metadata, subscriptionId, "trialing"),
      ),
    ),
  );
  return { ...checkout, subscriptionId };
}

/** Starts a Razorpay trial checkout and its trial. */
async function razorpayTrial(env: Env, learner: Learner) {
  const checkout = await startCheckout(env, learner);
  expect(checkout.response.status).toBe(201);
  const subscriptionId = checkout.subscriptionId!;
  expectProcessed(
    await env.deliver(
      razorpaySubscriptionEvent(
        "subscription.authenticated",
        checkout.metadata,
        subscriptionId,
        "authenticated",
      ),
    ),
  );
  return { ...checkout, subscriptionId };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.serial("community trials: checkout start", () => {
  it("starts a trial checkout: reserves the trial and records no pending invoice", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("trial@example.com");
    const checkout = await startCheckout(env, learner);
    expect(checkout.response.status).toBe(201);
    const form = new URLSearchParams(checkoutCall().body);
    expect(form.get("subscription_data[trial_period_days]")).toBe("7");
    expect(checkout.metadata.courselit_trial_days).toBe("7");
    const current = await state(env, learner);
    expect(current.attempt).toMatchObject({
      status: "pending",
      trialDays: 7,
      trialEndsAt: TRIAL_END,
      amountMinor: AMOUNT,
    });
    expect(current.usages).toMatchObject([
      { status: "reserved", communityCheckoutId: current.attempt!.id },
    ]);
    expect(current.invoices).toHaveLength(0);
    await env.runtime.close();
  });

  it("sells a normal paid checkout when the plan's trial can't be honoured", async () => {
    // Razorpay always needs a payment method.
    const env = await setup("razorpay", { trialRequiresPaymentMethod: false });
    const learner = await env.signUp("no-card@example.com");
    const checkout = await startCheckout(env, learner);
    expect(checkout.response.status).toBe(201);
    expect(checkout.metadata.courselit_trial_days).toBeUndefined();
    expect(JSON.parse(checkoutCall().body).start_at).toBeUndefined();
    const current = await state(env, learner);
    expect(current.attempt).toMatchObject({ trialDays: null, trialEndsAt: null });
    expect(current.usages).toHaveLength(0);
    expect(current.invoices).toMatchObject([{ status: "pending" }]);
    await env.runtime.close();
  });

  it("offers no trial on a community that requires approval", async () => {
    const env = await setup("stripe");
    await env.runtime.db
      .update(schema.communities)
      .set({ autoAcceptMembers: false })
      .where(eq(schema.communities.id, env.communityInternalId));
    const learner = await env.signUp("approval@example.com");
    const checkout = await startCheckout(env, learner);
    expect(checkout.response.status).toBe(201);
    expect(
      new URLSearchParams(checkoutCall().body).get(
        "subscription_data[trial_period_days]",
      ),
    ).toBeNull();
    expect((await state(env, learner)).attempt?.trialDays).toBeNull();
    await env.runtime.close();
  });

  it("offers no trial on a plan without one", async () => {
    const env = await setup("stripe", { trialDays: null });
    const learner = await env.signUp("plain@example.com");
    expect((await startCheckout(env, learner)).response.status).toBe(201);
    const current = await state(env, learner);
    expect(current.attempt?.trialDays).toBeNull();
    expect(current.usages).toHaveLength(0);
    expect(current.invoices).toHaveLength(1);
    await env.runtime.close();
  });

  it("offers no trial to a member moving from another plan", async () => {
    const env = await setup("stripe");
    const freePlan = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/communities/${env.communityId}/plans`,
      headers: env.admin,
      body: { name: "Free", kind: "free", type: "free" },
    });
    expect(freePlan.status).toBe(201);
    const learner = await env.signUp("upgrade@example.com");
    const joined = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${env.communityId}/checkout`,
      headers: { ...learner.headers, "idempotency-key": "join-free" },
      body: { planId: (freePlan.body as { id: string }).id, joiningReason: "Learning" },
    });
    expect(joined.status).toBe(201);
    expect((await state(env, learner)).membership?.status).toBe("active");

    // The checkout page shows the plan without the trial.
    const session = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
      headers: { host: "courselit-api:4000" },
      body: { communityId: env.communityId, planId: env.planId },
    });
    expect(session.status).toBe(201);
    const viewed = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${(session.body as { id: string }).id}`,
      headers: learner.headers,
    });
    expect(viewed.body).toMatchObject({ trialDays: null, trialAvailable: false });

    // And the upgrade is charged straight away, keeping the learner's trial.
    const checkout = await startCheckout(env, learner, "upgrade");
    expect(checkout.response.status).toBe(201);
    expect(
      new URLSearchParams(checkoutCall().body).get("subscription_data[trial_period_days]"),
    ).toBeNull();
    const current = await state(env, learner);
    expect(current.attempts.find((attempt) => attempt.planId !== current.attempt?.planId)).toBeDefined();
    expect(current.attempts.every((attempt) => attempt.trialDays === null)).toBe(true);
    expect(current.usages).toHaveLength(0);
    await env.runtime.close();
  });

  it("gives the trial back when the provider refuses the checkout", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("refused@example.com");
    refuseCheckouts = true;
    const checkout = await startCheckout(env, learner);
    expect(checkout.response.status).toBe(409);
    const current = await state(env, learner);
    expect(current.attempt?.status).toBe("failed");
    expect(current.usages).toMatchObject([{ status: "released" }]);

    // The learner can still have their trial.
    refuseCheckouts = false;
    const again = await startCheckout(env, learner, "second-try");
    expect(again.response.status).toBe(201);
    expect(again.metadata.courselit_trial_days).toBe("7");
    await env.runtime.close();
  });
});

describe.serial("community trials: Stripe lifecycle", () => {
  it("starts the trial once, waits out-of-order events, and converts on the first charge", async () => {
    const env = await setup("stripe");
    const productId = await includeAProduct(env);
    const learner = await env.signUp("lifecycle@example.com");
    const checkout = await startCheckout(env, learner);

    // Stripe can send `updated` (trialing → subscription.active) before
    // `created`: it waits, so it never grants access as a paid subscription.
    const updated = stripeEvent(
      "customer.subscription.updated",
      stripeSubscription(checkout.metadata, "sub_trial", "trialing"),
      "evt_early_update",
    );
    expect((await env.deliver(updated)).status).toBe(400);
    let current = await state(env, learner);
    expect(current.membership?.status).toBe("pending");
    expect(current.subscriptions).toHaveLength(0);

    // The trial checkout's own completion isn't a payment.
    expectProcessed(
      await env.deliver(
        stripeEvent("checkout.session.completed", {
          id: "cs_trial",
          object: "checkout.session",
          mode: "subscription",
          status: "complete",
          payment_status: "paid",
          amount_total: 0,
          currency: "usd",
          subscription: "sub_trial",
          metadata: checkout.metadata,
        }),
      ),
    );

    const created = stripeEvent(
      "customer.subscription.created",
      stripeSubscription(checkout.metadata, "sub_trial", "trialing"),
    );
    expectProcessed(await env.deliver(created));
    current = await state(env, learner);
    expect(current.attempt).toMatchObject({
      status: "trial_started",
      completedAt: null,
      trialEndsAt: TRIAL_END,
    });
    expect(current.subscriptions).toMatchObject([
      {
        providerSubscriptionId: "sub_trial",
        status: "active",
        trialEndsAt: TRIAL_END,
        trialConvertedAt: null,
        membershipId: current.membership!.id,
      },
    ]);
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_trial",
      subscriptionMethod: "stripe",
      sessionId: checkout.checkoutId,
    });
    expect(current.included).toMatchObject([{ entityId: productId, status: "active" }]);
    expect(current.usages).toMatchObject([{ status: "used" }]);
    expect(current.payments).toHaveLength(0);
    expect(current.invoices).toHaveLength(0);
    expect(current.purchases).toHaveLength(0);
    expect(await emailKeys(env, learner.email)).toContain(
      `trial-started:${current.attempt!.id}`,
    );

    // A repeat (another event id for the same start) changes nothing.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(checkout.metadata, "sub_trial", "trialing"),
        ),
      ),
    );
    expect((await state(env, learner)).subscriptions).toHaveLength(1);

    // The retried early event now applies harmlessly.
    expectProcessed(await env.deliver(updated));
    // The $0 trial invoice isn't a payment.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(checkout.metadata, {
            id: "in_trial",
            subscription: "sub_trial",
            amount: 0,
            reason: "subscription_create",
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.payments).toHaveLength(0);

    // The first charge after the trial converts it. Stripe moves the
    // subscription to its first paid period first; the invoice arriving after
    // must not pull the period end back to the trial's end.
    env.clock.set(new Date(TRIAL_END.getTime() + 3_600_000));
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(checkout.metadata, "sub_trial", "active", {
            current_period_end: PERIOD_END_SECONDS,
          }),
        ),
      ),
    );
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(checkout.metadata, {
            id: "in_first",
            subscription: "sub_trial",
            amount: AMOUNT,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    current = await state(env, learner);
    const convertedAt = new Date(TRIAL_END.getTime() + 3_600_000);
    expect(current.attempt).toMatchObject({ status: "paid", completedAt: convertedAt });
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      trialConvertedAt: convertedAt,
      currentPeriodEnd: new Date(PERIOD_END_SECONDS * 1000),
    });
    expect(current.payments).toMatchObject([
      { amountMinor: AMOUNT, status: "succeeded" },
    ]);
    expect(current.invoices).toMatchObject([
      { status: "paid", providerInvoiceId: "in_first" },
    ]);
    expect(current.purchases).toHaveLength(1);
    expect(current.membership?.status).toBe("active");
    expect(current.included).toMatchObject([{ entityId: productId, status: "active" }]);
    // Converting doesn't announce the member again.
    const joins = await env.runtime.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.type, "community_joined"));
    expect(joins.length).toBeLessThanOrEqual(1);

    // A renewal is a normal renewal.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(checkout.metadata, {
            id: "in_second",
            subscription: "sub_trial",
            amount: AMOUNT,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.payments).toHaveLength(2);
    expect(current.subscriptions[0]!.trialConvertedAt).toEqual(convertedAt);
    await env.runtime.close();
  });

  it("doesn't change another checkout's subscription when a trial start names it", async () => {
    const env = await setup("stripe");
    const first = await env.signUp("first-trial@example.com");
    await stripeTrial(env, first, "sub_first");
    const before = (await state(env, first)).subscriptions[0];

    const second = await env.signUp("second-trial@example.com");
    const checkout = await startCheckout(env, second);
    const wrong = await env.deliver(
      stripeEvent(
        "customer.subscription.created",
        stripeSubscription(checkout.metadata, "sub_first", "trialing"),
      ),
    );
    expect(wrong.status).toBe(400);
    const after = await state(env, second);
    expect(after.subscriptions).toEqual([before!]);
    expect(after.membership?.status).toBe("pending");
    expect(after.attempt?.status).toBe("pending");
    await env.runtime.close();
  });

  it("handles a failed first charge like a failed renewal, and a retry converts it", async () => {
    const env = await setup("stripe");
    const productId = await includeAProduct(env);
    const learner = await env.signUp("first-charge@example.com");
    const trial = await stripeTrial(env, learner);
    env.clock.set(new Date(TRIAL_END.getTime() + 3_600_000));

    // The failed charge never takes the checkout's "payment failed" path.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.payment_failed",
          stripeInvoice(trial.metadata, {
            id: "in_first",
            subscription: trial.subscriptionId,
            amount: AMOUNT,
            reason: "subscription_cycle",
            status: "open",
          }),
        ),
      ),
    );
    let current = await state(env, learner);
    expect(current.attempt?.status).toBe("trial_started");
    expect(current.membership?.status).toBe("active");
    expect(current.usages).toMatchObject([{ status: "used" }]);

    // Access stops at past_due, as for a renewal.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(trial.metadata, trial.subscriptionId, "past_due"),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("payment_failed");
    expect(current.included).toMatchObject([
      { entityId: productId, status: "payment_failed" },
    ]);
    expect(current.subscriptions[0]?.status).toBe("past_due");
    // Not "trial ended": the provider is still retrying.
    expect(
      (await emailKeys(env, learner.email)).some((key) =>
        key.startsWith("trial-ended:"),
      ),
    ).toBe(false);

    // A successful retry brings everything back and converts the trial.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(trial.metadata, {
            id: "in_first",
            subscription: trial.subscriptionId,
            amount: AMOUNT,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.included).toMatchObject([{ entityId: productId, status: "active" }]);
    expect(current.attempt?.status).toBe("paid");
    expect(current.subscriptions[0]).toMatchObject({ status: "active" });
    expect(current.subscriptions[0]?.trialConvertedAt).not.toBeNull();
    await env.runtime.close();
  });

  it("ends access when Stripe ends an unpaid trial, and the trial stays used", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("unpaid-trial@example.com");
    const trial = await stripeTrial(env, learner);
    env.clock.set(TRIAL_END);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(trial.metadata, trial.subscriptionId, "canceled"),
        ),
      ),
    );
    let current = await state(env, learner);
    expect(current.membership?.status).toBe("expired");
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    expect(current.usages).toMatchObject([{ status: "used" }]);
    expect(await emailKeys(env, learner.email)).toContain(
      `trial-ended:${current.subscriptions[0]!.id}`,
    );

    // A new checkout charges the normal price straight away. (Back to the
    // start, while the learner's session is still valid.)
    env.clock.set(NOW);
    const again = await startCheckout(env, learner, "after-trial");
    expect(again.response.status).toBe(201);
    expect(again.metadata.courselit_trial_days).toBeUndefined();
    current = await state(env, learner);
    const next = current.attempts.find(
      (attempt) => attempt.publicId === again.checkoutId,
    );
    expect(next).toMatchObject({ trialDays: null });
    expect(
      current.invoices.filter((invoice) => invoice.checkoutId === next!.id),
    ).toMatchObject([{ status: "pending" }]);
    await env.runtime.close();
  });

  it("keeps access until the trial ends when the learner leaves during it", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("leaver@example.com");
    const trial = await stripeTrial(env, learner);
    env.clock.set(new Date(NOW.getTime() + 2 * DAY));
    const left = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${env.communityId}/leave`,
      headers: learner.headers,
      body: {},
    });
    expect(left).toMatchObject({
      status: 200,
      body: { left: false, accessEndsAt: TRIAL_END.toISOString() },
    });
    const [cancel] = subscriptionCalls(trial.subscriptionId);
    expect(cancel?.method).toBe("POST");
    expect(new URLSearchParams(cancel!.body).get("cancel_at_period_end")).toBe("true");
    let current = await state(env, learner);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      cancelAt: TRIAL_END,
    });
    expect(current.membership?.status).toBe("active");

    // Stripe confirms; access continues until Stripe ends it at the trial end.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(trial.metadata, trial.subscriptionId, "trialing", {
            cancel_at_period_end: true,
            cancel_at: TRIAL_END_SECONDS,
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.subscriptions[0]?.cancelAt).toEqual(TRIAL_END);
    await env.runtime.close();
  });

  it("cancels at once and removes access when staff remove a trialing member", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("removed@example.com");
    const trial = await stripeTrial(env, learner);
    const membership = (await state(env, learner)).membership!;
    const removed = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/community-memberships/${membership.publicId}`,
      headers: env.admin,
      body: { status: "rejected", rejectionReason: "Removed by staff" },
    });
    expect(removed.status).toBe(200);
    expect(subscriptionCalls(trial.subscriptionId)).toMatchObject([
      { method: "DELETE" },
    ]);
    const current = await state(env, learner);
    expect(current.membership?.status).toBe("rejected");
    expect(current.subscriptions[0]?.status).toBe("cancelled");
    await env.runtime.close();
  });

  it("cancels a second trial completed in another tab, with no charge", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("two-tabs@example.com");
    const first = await startCheckout(env, learner, "tab-1");
    const second = await startCheckout(env, learner, "tab-2");
    expect(second.metadata.courselit_trial_days).toBe("7");
    let current = await state(env, learner);
    const secondAttempt = current.attempts.find(
      (row) => row.publicId === second.checkoutId,
    )!;
    // The later checkout took the reservation over.
    expect(current.usages).toMatchObject([
      { status: "reserved", communityCheckoutId: secondAttempt.id },
    ]);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(second.metadata, "sub_tab_2", "trialing"),
        ),
      ),
    );
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(first.metadata, "sub_tab_1", "trialing"),
        ),
      ),
    );
    expect(subscriptionCalls("sub_tab_1")).toMatchObject([{ method: "DELETE" }]);
    current = await state(env, learner);
    const firstAttempt = current.attempts.find(
      (row) => row.publicId === first.checkoutId,
    )!;
    expect(firstAttempt.status).toBe("cancelled");
    expect(
      current.attempts.find((row) => row.publicId === second.checkoutId)?.status,
    ).toBe("trial_started");
    expect(current.subscriptions).toHaveLength(1);
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_tab_2",
    });
    expect(current.usages).toMatchObject([
      { status: "used", communityCheckoutId: secondAttempt.id },
    ]);

    // Stripe confirms the cancellation; it touches nothing else.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.deleted",
          stripeSubscription(first.metadata, "sub_tab_1", "canceled"),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.subscriptions).toHaveLength(1);
    await env.runtime.close();
  });

  it("gives the trial to the first tab that starts it, even one that lost the reservation", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("first-wins@example.com");
    const first = await startCheckout(env, learner, "tab-1");
    const second = await startCheckout(env, learner, "tab-2");
    let current = await state(env, learner);
    const firstAttempt = current.attempts.find(
      (row) => row.publicId === first.checkoutId,
    )!;
    const secondAttempt = current.attempts.find(
      (row) => row.publicId === second.checkoutId,
    )!;
    expect(current.usages).toMatchObject([
      { status: "reserved", communityCheckoutId: secondAttempt.id },
    ]);
    // The first tab's trial starts first: the reservation moves to it.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(first.metadata, "sub_first", "trialing"),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.usages).toMatchObject([
      { status: "used", communityCheckoutId: firstAttempt.id },
    ]);
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_first",
    });
    // The second tab then starts too late: cancelled at once, uncharged.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(second.metadata, "sub_second", "trialing"),
        ),
      ),
    );
    expect(subscriptionCalls("sub_second")).toMatchObject([{ method: "DELETE" }]);
    expect(subscriptionCalls("sub_first")).toHaveLength(0);
    current = await state(env, learner);
    expect(current.attempts.find((row) => row.id === secondAttempt.id)?.status).toBe(
      "cancelled",
    );
    expect(current.attempts.find((row) => row.id === firstAttempt.id)?.status).toBe(
      "trial_started",
    );
    expect(current.membership).toMatchObject({
      status: "active",
      subscriptionId: "sub_first",
    });
    expect(current.usages).toMatchObject([
      { status: "used", communityCheckoutId: firstAttempt.id },
    ]);
    await env.runtime.close();
  });

  it("starts a trial whose reservation an expired session released, and completes its session", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("slow@example.com");
    const checkout = await startCheckout(env, learner);
    let current = await state(env, learner);
    const now = env.clock.now();
    const sessionId = crypto.randomUUID();
    await env.runtime.db.insert(schema.storefrontCheckoutSessions).values({
      id: sessionId,
      publicId: "cse_slow",
      schoolId: env.world.schoolA.id,
      entityType: "community",
      communityId: env.communityInternalId,
      planId: current.attempt!.planId,
      schoolAccountId: learner.account.id,
      communityCheckoutId: current.attempt!.id,
      status: "open",
      expiresAt: new Date(now.getTime() + DAY),
      createdAt: now,
      updatedAt: now,
    });
    // The session expired while the learner was still at the provider.
    await env.runtime.db.update(schema.learnerTrialUsages).set({ status: "released" });
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(checkout.metadata, "sub_slow", "trialing"),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.attempt?.status).toBe("trial_started");
    expect(current.membership?.status).toBe("active");
    expect(current.usages.filter((usage) => usage.status === "used")).toMatchObject([
      { communityCheckoutId: current.attempt!.id },
    ]);
    expect(subscriptionCalls("sub_slow")).toHaveLength(0);
    const [session] = await env.runtime.db
      .select()
      .from(schema.storefrontCheckoutSessions)
      .where(eq(schema.storefrontCheckoutSessions.id, sessionId));
    expect(session?.status).toBe("completed");
    await env.runtime.close();
  });

  it("stops waiting for a trial start after a day", async () => {
    const env = await setup("stripe");
    const learner = await env.signUp("late-start@example.com");
    const checkout = await startCheckout(env, learner);
    const updated = stripeEvent(
      "customer.subscription.updated",
      stripeSubscription(checkout.metadata, "sub_late", "active"),
    );
    expect((await env.deliver(updated)).status).toBe(400);
    env.clock.set(new Date(NOW.getTime() + DAY));
    // Processed like a normal checkout's event: recorded, with access.
    expectProcessed(await env.deliver(updated));
    let current = await state(env, learner);
    expect(current.subscriptions).toMatchObject([
      { providerSubscriptionId: "sub_late", status: "active", trialEndsAt: null },
    ]);
    expect(current.membership?.status).toBe("active");
    // The trial start still counts if it turns up after all.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(checkout.metadata, "sub_late", "trialing"),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.attempt?.status).toBe("trial_started");
    expect(current.subscriptions).toHaveLength(1);
    expect(current.subscriptions[0]?.trialEndsAt).not.toBeNull();
    await env.runtime.close();
  });

  it("keeps a normal subscription's events working as before", async () => {
    const env = await setup("stripe", { trialDays: null });
    const learner = await env.signUp("normal@example.com");
    const checkout = await startCheckout(env, learner);
    // Without a trial, a subscription event still records the subscription
    // and grants access straight away.
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.created",
          stripeSubscription(checkout.metadata, "sub_normal", "active", {
            trial_end: null,
          }),
        ),
      ),
    );
    const current = await state(env, learner);
    expect(current.subscriptions).toMatchObject([
      { providerSubscriptionId: "sub_normal", status: "active", trialEndsAt: null },
    ]);
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });
});

describe.serial("community trials: Razorpay", () => {
  it("starts on subscription.authenticated, ignores the authorisation and converts on the charge", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp@example.com");
    const checkout = await startCheckout(env, learner);
    const body = JSON.parse(checkoutCall().body) as { start_at?: number };
    expect(body.start_at).toBeGreaterThan(0);
    expect(
      (checkout.response.body as { checkoutData: { notes?: Record<string, string> } })
        .checkoutData.notes?.courselit_trial_days,
    ).toBe("7");
    const subscriptionId = checkout.subscriptionId!;
    expectProcessed(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.authenticated",
          checkout.metadata,
          subscriptionId,
          "authenticated",
        ),
      ),
    );
    // The refundable authorisation payment's failure isn't a failed charge.
    expectProcessed(
      await env.deliver({
        entity: "event",
        event: "payment.failed",
        created_at: Math.floor(NOW.getTime() / 1000),
        payload: {
          payment: {
            entity: {
              id: "pay_auth",
              entity: "payment",
              amount: 500,
              currency: "INR",
              status: "failed",
              invoice_id: null,
              notes: checkout.metadata,
            },
          },
        },
      }),
    );
    let current = await state(env, learner);
    expect(current.attempt?.status).toBe("trial_started");
    expect(current.membership?.status).toBe("active");
    expect(current.subscriptions[0]).toMatchObject({ trialEndsAt: TRIAL_END });
    expect(current.payments).toHaveLength(0);

    env.clock.set(TRIAL_END);
    expectProcessed(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.charged",
          checkout.metadata,
          subscriptionId,
          "active",
          {
            id: "pay_first",
            amount: AMOUNT,
            status: "captured",
            invoice_id: "inv_first",
          },
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.attempt).toMatchObject({ status: "paid", completedAt: TRIAL_END });
    expect(current.subscriptions[0]?.trialConvertedAt).toEqual(TRIAL_END);
    expect(current.invoices).toMatchObject([
      { status: "paid", providerInvoiceId: "inv_first" },
    ]);
    await env.runtime.close();
  });

  it("keeps access after leaving during the trial, though Razorpay cancels at once", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp-leaver@example.com");
    const trial = await razorpayTrial(env, learner);
    const left = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${env.communityId}/leave`,
      headers: learner.headers,
      body: {},
    });
    expect(left).toMatchObject({
      status: 200,
      body: { left: false, accessEndsAt: TRIAL_END.toISOString() },
    });
    // The cycle-end cancel is refused during the trial; the adapter cancels at once.
    expect(
      subscriptionCalls(trial.subscriptionId)
        .filter((call) => call.url.endsWith("/cancel"))
        .map((call) => JSON.parse(call.body)),
    ).toEqual([{ cancel_at_cycle_end: 1 }, { cancel_at_cycle_end: 0 }]);
    expect((await state(env, learner)).subscriptions[0]?.cancelAt).toEqual(TRIAL_END);

    // Razorpay reports the cancellation straight away; access stays.
    expectProcessed(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.cancelled",
          trial.metadata,
          trial.subscriptionId,
          "cancelled",
        ),
      ),
    );
    let current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.subscriptions[0]).toMatchObject({
      status: "cancelled",
      cancelAt: TRIAL_END,
    });
    expect(
      (await emailKeys(env, learner.email)).some((key) =>
        key.startsWith("trial-ended:"),
      ),
    ).toBe(false);

    // Reopening checkout keeps the access and asks the provider nothing.
    const before = calls.length;
    const reopened = await startCheckout(env, learner, "reopen");
    expect(reopened.response).toMatchObject({
      status: 201,
      body: { status: "trial_started" },
    });
    expect(calls.length).toBe(before);
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.attempts).toHaveLength(1);
    await env.runtime.close();
  });

  it("treats a charge before the trial started as a normal first payment", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp-charged@example.com");
    const checkout = await startCheckout(env, learner);
    const subscriptionId = checkout.subscriptionId!;
    // Razorpay charged the full price instead of starting the trial.
    expectProcessed(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.charged",
          checkout.metadata,
          subscriptionId,
          "active",
          {
            id: "pay_charged",
            amount: AMOUNT,
            status: "captured",
            invoice_id: "inv_charged",
          },
        ),
      ),
    );
    let current = await state(env, learner);
    expect(current.attempt).toMatchObject({
      status: "paid",
      trialDays: null,
      trialEndsAt: null,
    });
    expect(current.payments).toMatchObject([{ amountMinor: AMOUNT }]);
    expect(current.invoices).toMatchObject([{ status: "paid" }]);
    expect(current.membership?.status).toBe("active");
    expect(current.usages).toMatchObject([{ status: "released" }]);

    // A late trial start for the paid attempt changes nothing.
    expect(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.authenticated",
          checkout.metadata,
          subscriptionId,
          "authenticated",
        ),
      ),
    ).toMatchObject({ status: 200, body: { status: "ignored" } });
    current = await state(env, learner);
    expect(current.attempt?.status).toBe("paid");
    expect(current.subscriptions.every((row) => row.trialEndsAt === null)).toBe(true);
    expect(
      (await emailKeys(env, learner.email)).some((key) =>
        key.startsWith("trial-started:"),
      ),
    ).toBe(false);
    await env.runtime.close();
  });

  it("keeps access when Razorpay's cancelled webhook arrives before the leave returns", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp-race@example.com");
    const trial = await razorpayTrial(env, learner);
    let webhookStatus = 0;
    duringCall = async (call) => {
      if (!call.url.endsWith("/cancel")) return;
      duringCall = null;
      // `cancelAt` is already recorded, so the webhook keeps the access.
      expect((await state(env, learner)).subscriptions[0]?.cancelAt).toEqual(TRIAL_END);
      webhookStatus = (
        await env.deliver(
          razorpaySubscriptionEvent(
            "subscription.cancelled",
            trial.metadata,
            trial.subscriptionId,
            "cancelled",
          ),
        )
      ).status;
    };
    const left = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${env.communityId}/leave`,
      headers: learner.headers,
      body: {},
    });
    expect(webhookStatus).toBe(200);
    expect(left).toMatchObject({
      status: 200,
      body: { left: false, accessEndsAt: TRIAL_END.toISOString() },
    });
    const current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.subscriptions[0]).toMatchObject({
      status: "cancelled",
      cancelAt: TRIAL_END,
    });
    await env.runtime.close();
  });

  it("puts the trial back as it was when the provider's cancel fails", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp-fail@example.com");
    await razorpayTrial(env, learner);
    failingUrl = /\/cancel$/;
    const left = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${env.communityId}/leave`,
      headers: learner.headers,
      body: {},
    });
    expect(left.status).toBe(409);
    const current = await state(env, learner);
    expect(current.subscriptions[0]).toMatchObject({
      status: "active",
      cancelAt: null,
    });
    expect(current.membership?.status).toBe("active");
    await env.runtime.close();
  });

  it("ends access when Razorpay ends a trial nobody cancelled", async () => {
    const env = await setup("razorpay");
    const learner = await env.signUp("rzp-halted@example.com");
    const trial = await razorpayTrial(env, learner);
    env.clock.set(new Date(TRIAL_END.getTime() + 3 * DAY));
    // Retries of the first charge ran out.
    expectProcessed(
      await env.deliver(
        razorpaySubscriptionEvent(
          "subscription.halted",
          trial.metadata,
          trial.subscriptionId,
          "halted",
        ),
      ),
    );
    const current = await state(env, learner);
    expect(current.membership?.status).toBe("expired");
    expect(await emailKeys(env, learner.email)).toContain(
      `trial-ended:${current.subscriptions[0]!.id}`,
    );
    await env.runtime.close();
  });
});

describe.serial("community renewals: recovery after past_due", () => {
  it("restores included products when a renewal succeeds after past_due", async () => {
    const env = await setup("stripe", { trialDays: null });
    const productId = await includeAProduct(env);
    const learner = await env.signUp("recovery@example.com");
    const checkout = await startCheckout(env, learner);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(checkout.metadata, {
            id: "in_1",
            subscription: "sub_paid",
            amount: AMOUNT,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    let current = await state(env, learner);
    expect(current.attempt?.status).toBe("paid");
    expect(current.included).toMatchObject([{ entityId: productId, status: "active" }]);
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "customer.subscription.updated",
          stripeSubscription(checkout.metadata, "sub_paid", "past_due", {
            trial_end: null,
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("payment_failed");
    expect(current.included[0]?.status).toBe("payment_failed");
    expectProcessed(
      await env.deliver(
        stripeEvent(
          "invoice.paid",
          stripeInvoice(checkout.metadata, {
            id: "in_2",
            subscription: "sub_paid",
            amount: AMOUNT,
            reason: "subscription_cycle",
          }),
        ),
      ),
    );
    current = await state(env, learner);
    expect(current.membership?.status).toBe("active");
    expect(current.included).toMatchObject([{ entityId: productId, status: "active" }]);
    await env.runtime.close();
  });
});
