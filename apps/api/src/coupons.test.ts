import { afterEach, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import {
  acceptedPaymentAmounts,
  assertCouponUsesLeft,
  couponBelowMinimum,
  discountedPaymentsFor,
  discountForAmount,
  paymentDiscount,
  priceCheckout,
  withAddOn,
} from "./coupons.js";
import * as schema from "./db/schema/index.js";
import type { PaymentProvider } from "./payments.js";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

type PlanRow = typeof schema.storefrontPlans.$inferSelect;

function plan(overrides: Partial<PlanRow>): PlanRow {
  return {
    id: "plan",
    publicId: "pln_1",
    schoolId: "school",
    entityType: "product",
    entityId: "prd_1",
    name: "Plan",
    description: "",
    includedProducts: [],
    includesAllProducts: false,
    providerProductId: null,
    kind: "one_time",
    oneTimeAmount: null,
    emiAmount: null,
    emiTotalInstallments: null,
    subscriptionMonthlyAmount: null,
    subscriptionYearlyAmount: null,
    amountMinor: 2500,
    billingInterval: null,
    installmentCount: null,
    trialDays: null,
    trialRequiresPaymentMethod: true,
    status: "active",
    isDefault: true,
    recommended: false,
    createdBy: "user",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function coupon(
  overrides: Partial<typeof schema.coupons.$inferSelect>,
): typeof schema.coupons.$inferSelect {
  return {
    id: "coupon",
    publicId: "cpn_1",
    schoolId: "school",
    code: "LAUNCH20",
    discountType: "percent",
    percentOff: 20,
    amountOffMinor: null,
    currency: null,
    appliesTo: "all",
    productIds: [],
    communityIds: [],
    planIds: [],
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    maxRedemptionsPerCustomer: null,
    duration: "once",
    durationPayments: null,
    status: "active",
    createdBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

describe("discount code pricing", () => {
  it("takes a percentage or a fixed amount off, never more than the price", () => {
    expect(discountForAmount(coupon({ percentOff: 20 }), 2500, "USD")).toBe(500);
    // 15% of $9.99 is 149.85 cents: rounded to a whole cent.
    expect(discountForAmount(coupon({ percentOff: 15 }), 999, "USD")).toBe(150);
    expect(
      discountForAmount(
        coupon({ discountType: "fixed", percentOff: null, amountOffMinor: 5000 }),
        2500,
        "USD",
      ),
    ).toBe(2500);
    // Three-decimal currencies charge in 0.010 steps.
    expect(discountForAmount(coupon({ percentOff: 33 }), 10_000, "KWD")).toBe(3300);
    expect(discountForAmount(coupon({ percentOff: 33 }), 1_230, "KWD") % 10).toBe(0);
    expect(discountForAmount(coupon({ percentOff: 10 }), 1_005, "JPY")).toBe(101);
  });

  it("discounts the payments its duration covers", () => {
    const monthly = plan({ kind: "subscription", billingInterval: "month" });
    const installments = plan({
      kind: "installment",
      billingInterval: "month",
      installmentCount: 3,
    });
    expect(discountedPaymentsFor(coupon({ duration: "once" }), monthly)).toBe(1);
    expect(
      discountedPaymentsFor(
        coupon({ duration: "repeating", durationPayments: 3 }),
        monthly,
      ),
    ).toBe(3);
    expect(discountedPaymentsFor(coupon({ duration: "forever" }), monthly)).toBeNull();
    // A code covering every installment discounts them all.
    expect(
      discountedPaymentsFor(
        coupon({ duration: "repeating", durationPayments: 6 }),
        installments,
      ),
    ).toBeNull();
    expect(discountedPaymentsFor(coupon({ duration: "once" }), plan({}))).toBeNull();
  });

  it("is free only when nothing is ever charged", () => {
    const full = coupon({ percentOff: 100 });
    expect(priceCheckout(plan({}), "USD", full)).toMatchObject({
      amountMinor: 0,
      subtotalAmountMinor: 2500,
      discountAmountMinor: 2500,
      free: true,
    });
    const firstMonthFree = priceCheckout(
      plan({ kind: "subscription", billingInterval: "month" }),
      "USD",
      full,
    );
    expect(firstMonthFree).toMatchObject({
      amountMinor: 0,
      discountedPayments: 1,
      laterAmountMinor: 2500,
      free: false,
    });
    expect(
      priceCheckout(
        plan({ kind: "subscription", billingInterval: "month" }),
        "USD",
        coupon({ percentOff: 100, duration: "forever" }),
      ).free,
    ).toBe(true);
  });

  it("can't leave a payment the provider won't take", () => {
    const off = (amountOffMinor: number, row = plan({ amountMinor: 2000 })) =>
      priceCheckout(
        row,
        "USD",
        coupon({ discountType: "fixed", percentOff: null, amountOffMinor }),
      );
    expect(couponBelowMinimum(off(1970), "stripe", "USD")).toBe(true);
    expect(couponBelowMinimum(off(1950), "stripe", "USD")).toBe(false);
    // Nothing to pay is fine: free, or a first payment that costs nothing.
    expect(couponBelowMinimum(off(2000), "stripe", "USD")).toBe(false);
    const installments = plan({
      kind: "installment",
      billingInterval: "month",
      installmentCount: 3,
      amountMinor: 2000,
      emiAmount: 20,
    });
    expect(couponBelowMinimum(off(2000, installments), "stripe", "USD")).toBe(false);
    // Only the first payment is discounted, and it is still too small.
    expect(couponBelowMinimum(off(1970, installments), "stripe", "USD")).toBe(true);
    expect(
      couponBelowMinimum(
        priceCheckout(plan({ amountMinor: 2000 }), "USD", coupon({ percentOff: 99 })),
        "stripe",
        "USD",
      ),
    ).toBe(true);
    // An add-on is paid together with the plan.
    expect(couponBelowMinimum(withAddOn(off(1970), 500), "stripe", "USD")).toBe(false);
    // Without a code, a currency without a minimum, or a provider: not the code.
    expect(
      couponBelowMinimum(
        priceCheckout(plan({ amountMinor: 30 }), "USD", null),
        "stripe",
        "USD",
      ),
    ).toBe(false);
    expect(couponBelowMinimum(off(1970), "razorpay", "USD")).toBe(false);
    expect(couponBelowMinimum(off(1970), null, "USD")).toBe(false);
  });

  it("accepts the full price for payments after the discount ends", () => {
    const attempt = {
      amountMinor: 2000,
      couponId: "c",
      couponCode: "LAUNCH20",
      subtotalAmountMinor: 2500,
      discountedPayments: 1,
    };
    expect(acceptedPaymentAmounts(attempt)).toEqual([2000, 2500]);
    expect(acceptedPaymentAmounts({ ...attempt, discountedPayments: null })).toEqual([
      2000,
    ]);
    expect(paymentDiscount(attempt, 2000)).toEqual({
      couponCode: "LAUNCH20",
      discountAmountMinor: 500,
    });
    expect(paymentDiscount(attempt, 2500)).toEqual({
      couponCode: null,
      discountAmountMinor: 0,
    });
  });
});

type Env = {
  runtime: Runtime;
  world: SeededWorld;
  provider: MemoryPaymentProvider;
  clock: MovableClock;
  admin: Record<string, string>;
};

type MovableClock = Clock & { advance(ms: number): void };

function movableClock(start: string): MovableClock {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

async function setup(paymentProvider?: PaymentProvider): Promise<Env> {
  const clock = movableClock("2026-05-01T00:00:00.000Z");
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: paymentProvider ?? provider,
  });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  return {
    runtime,
    world,
    provider,
    clock,
    admin: { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId },
  };
}

let productCount = 0;
async function createProduct(
  env: Env,
  planBody: Record<string, unknown>,
): Promise<{ productId: string; planId: string }> {
  const product = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: env.admin,
    body: { title: `Course ${++productCount}`, description: "" },
  });
  const productId = (product.body as { id: string }).id;
  const created = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: env.admin,
    body: planBody,
  });
  expect(created.status).toBe(201);
  await ensureLiveLesson(env.runtime, productId);
  const published = await dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: env.admin,
    body: { status: "published" },
  });
  expect(published.status).toBe(200);
  return { productId, planId: (created.body as { id: string }).id };
}

const ONE_TIME = { name: "Lifetime", kind: "one_time", amountMinor: 2500 };
const MONTHLY = {
  name: "Monthly",
  kind: "subscription",
  type: "subscription",
  subscriptionMonthlyAmount: 25,
  amountMinor: 2500,
  billingInterval: "month",
};

async function createCoupon(env: Env, body: Record<string, unknown>) {
  const response = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/coupons",
    headers: env.admin,
    body,
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; code: string };
}

let learnerCount = 0;
async function learner(env: Env) {
  learnerCount += 1;
  const signedUp = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: {},
    body: {
      schoolId: env.world.schoolA.publicId,
      email: `coupon-learner-${learnerCount}@example.com`,
      password: "learner-password-1",
      name: "Learner",
    },
  });
  expect(signedUp.status).toBe(201);
  const cookie = (signedUp.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!;
  return { cookie, "x-school-id": env.world.schoolA.publicId };
}

async function openSession(env: Env, body: Record<string, unknown>, headers = {}) {
  const session = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
    headers,
    body,
  });
  expect(session.status).toBe(201);
  return (session.body as { id: string }).id;
}

function applyCode(env: Env, sessionId: string, code: string, headers = {}) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}/coupon`,
    headers,
    body: { code },
  });
}

function startSession(env: Env, sessionId: string, headers: Record<string, string>) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `/v1/learner/checkout-sessions/${sessionId}/checkout`,
    headers,
    body: { returnUrl: "http://localhost:3000/checkout" },
  });
}

function paymentEvent(
  env: Env,
  id: string,
  type: string,
  data: Record<string, unknown>,
) {
  return dispatch(env.runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": id },
    rawBody: JSON.stringify({ type, data: { currency: "USD", ...data } }),
  });
}

function pay(env: Env, id: string, data: Record<string, unknown>) {
  return paymentEvent(env, id, "payment.succeeded", data);
}

/** Apply a code, start the checkout and pay what CourseLit asks for. */
async function buyWithCode(
  env: Env,
  target: { productId: string; planId: string },
  code: string,
  paymentId: string,
  extra: Record<string, unknown> = {},
) {
  const buyer = await learner(env);
  const sessionId = await openSession(env, target);
  expect((await applyCode(env, sessionId, code, buyer)).status).toBe(200);
  const checkout = await startSession(env, sessionId, buyer);
  expect(checkout.status).toBe(201);
  const started = checkout.body as { id: string; amountMinor: number };
  expect(
    (
      await pay(env, `evt-${paymentId}`, {
        payment_id: paymentId,
        amount: started.amountMinor,
        metadata: { courselit_checkout_id: started.id },
        ...extra,
      })
    ).status,
  ).toBe(200);
  return { buyer, checkoutId: started.id };
}

function getCoupon(env: Env, id: string) {
  return dispatch(env.runtime, {
    method: "GET",
    path: `/v1/coupons/${id}`,
    headers: env.admin,
  });
}

function disableCoupon(env: Env, id: string) {
  return dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/coupons/${id}`,
    headers: env.admin,
    body: { status: "disabled" },
  });
}

describe.serial("discount codes", () => {
  it("lets staff with commerce access create, change and delete codes", async () => {
    const env = await setup();
    const { productId } = await createProduct(env, ONE_TIME);
    const created = await createCoupon(env, {
      code: "launch20",
      discountType: "percent",
      percentOff: 20,
      appliesTo: "selected",
      productIds: [productId],
      maxRedemptions: 10,
    });
    expect(created).toMatchObject({
      code: "LAUNCH20",
      state: "active",
      redemptions: 0,
    });

    const duplicate = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/coupons",
      headers: env.admin,
      body: { code: "Launch20", discountType: "fixed", amountOffMinor: 500 },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ details: { reason: "coupon_code_taken" } });

    const foreign = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/coupons",
      headers: env.admin,
      body: {
        code: "OTHER",
        discountType: "percent",
        percentOff: 10,
        appliesTo: "selected",
        productIds: ["prd_not_ours"],
      },
    });
    expect(foreign.status).toBe(400);
    expect(foreign.body).toMatchObject({
      details: { reason: "coupon_product_not_found" },
    });

    const memberAttempt = await dispatch(env.runtime, {
      method: "POST",
      path: "/v1/coupons",
      headers: {
        cookie: env.world.member.sessionCookie,
        "x-school-id": env.world.schoolA.publicId,
      },
      body: { code: "MEMBER", discountType: "percent", percentOff: 10 },
    });
    expect(memberAttempt.status).toBe(403);

    const disabled = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/coupons/${created.id}`,
      headers: env.admin,
      body: { status: "disabled", endsAt: "2026-06-01T00:00:00.000Z" },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body).toMatchObject({
      state: "disabled",
      endsAt: "2026-06-01T00:00:00.000Z",
    });

    const listed = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/coupons",
      headers: env.admin,
    });
    expect((listed.body as { items: unknown[] }).items).toHaveLength(1);

    const deleted = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/coupons/${created.id}`,
      headers: env.admin,
    });
    expect(deleted.status).toBe(200);
    const gone = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/coupons/${created.id}`,
      headers: env.admin,
    });
    expect(gone.status).toBe(404);
  });

  it("prices a checkout session on the server and explains codes it refuses", async () => {
    const env = await setup();
    const { productId, planId } = await createProduct(env, ONE_TIME);
    const other = await createProduct(env, ONE_TIME);
    await createCoupon(env, {
      code: "LAUNCH20",
      discountType: "percent",
      percentOff: 20,
    });
    await createCoupon(env, {
      code: "OTHERONLY",
      discountType: "percent",
      percentOff: 50,
      appliesTo: "selected",
      productIds: [other.productId],
    });
    await createCoupon(env, {
      code: "LATER",
      discountType: "percent",
      percentOff: 50,
      startsAt: "2026-06-01T00:00:00.000Z",
    });
    await createCoupon(env, {
      code: "OVER",
      discountType: "percent",
      percentOff: 50,
      endsAt: "2026-04-01T00:00:00.000Z",
      startsAt: "2026-03-01T00:00:00.000Z",
    });
    const sessionId = await openSession(env, { productId, planId });

    const unknown = await applyCode(env, sessionId, "NOPE");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ details: { reason: "coupon_not_found" } });
    for (const [code, reason] of [
      ["OTHERONLY", "coupon_not_applicable"],
      ["LATER", "coupon_not_started"],
      ["OVER", "coupon_expired"],
    ]) {
      const refused = await applyCode(env, sessionId, code!);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ details: { reason } });
    }

    const applied = await applyCode(env, sessionId, " launch20 ");
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({
      amountMinor: 2000,
      subtotalAmountMinor: 2500,
      discountAmountMinor: 500,
      laterAmountMinor: null,
      coupon: { code: "LAUNCH20", discountType: "percent", percentOff: 20 },
    });
    const read = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}`,
      headers: {},
    });
    expect(read.body).toMatchObject({
      amountMinor: 2000,
      coupon: { code: "LAUNCH20" },
    });

    const removed = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}/coupon`,
      headers: {},
    });
    expect(removed.body).toMatchObject({
      amountMinor: 2500,
      discountAmountMinor: 0,
      coupon: null,
    });
  });

  it("charges the discounted price, records the code on the payment and counts it once paid", async () => {
    const env = await setup();
    const { productId, planId } = await createProduct(env, ONE_TIME);
    const code = await createCoupon(env, {
      code: "ONCEONLY",
      discountType: "fixed",
      amountOffMinor: 1000,
      maxRedemptions: 1,
    });

    // An abandoned checkout doesn't use up the code.
    const abandoner = await learner(env);
    const abandoned = await openSession(env, { productId, planId });
    await applyCode(env, abandoned, "ONCEONLY", abandoner);
    const started = await startSession(env, abandoned, abandoner);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({
      amountMinor: 1500,
      subtotalAmountMinor: 2500,
      discountAmountMinor: 1000,
      couponCode: "ONCEONLY",
    });
    expect(env.provider.checkouts[0]?.paymentPlan.amountMinor).toBe(1500);
    expect(env.provider.checkouts[0]?.discount).toBeUndefined();

    const buyer = await learner(env);
    const sessionId = await openSession(env, { productId, planId });
    expect((await applyCode(env, sessionId, "ONCEONLY", buyer)).status).toBe(200);
    const checkout = await startSession(env, sessionId, buyer);
    expect(checkout.status).toBe(201);
    const checkoutId = (checkout.body as { id: string }).id;

    // The browser can't choose the price: the gateway must report what
    // CourseLit asked for.
    const tampered = await pay(env, "evt-tampered", {
      payment_id: "pi_tampered",
      amount: 100,
      metadata: { courselit_checkout_id: checkoutId },
    });
    expect(tampered.status).not.toBe(200);
    const paid = await pay(env, "evt-paid", {
      payment_id: "pi_paid",
      amount: 1500,
      metadata: { courselit_checkout_id: checkoutId },
    });
    expect(paid.status).toBe(200);

    const [payment] = await env.runtime.db
      .select()
      .from(schema.storefrontPayments)
      .where(eq(schema.storefrontPayments.providerPaymentId, "pi_paid"));
    expect(payment).toMatchObject({
      amountMinor: 1500,
      couponCode: "ONCEONLY",
      discountAmountMinor: 1000,
    });
    const [invoice] = await env.runtime.db
      .select()
      .from(schema.storefrontInvoices)
      .where(eq(schema.storefrontInvoices.paymentId, payment!.id));
    expect(invoice).toMatchObject({
      couponCode: "ONCEONLY",
      discountAmountMinor: 1000,
    });

    const stats = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/coupons/${code.id}`,
      headers: env.admin,
    });
    expect(stats.body).toMatchObject({
      redemptions: 1,
      revenueMinor: 1500,
      discountGivenMinor: 1000,
      state: "used_up",
    });

    const purchases = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: buyer,
    });
    expect((purchases.body as { items: unknown[] }).items[0]).toMatchObject({
      couponCode: "ONCEONLY",
      discountAmountMinor: 1000,
    });

    // The limit is reached, so the next learner is turned away.
    const late = await openSession(env, { productId, planId });
    const refused = await applyCode(env, late, "ONCEONLY", await learner(env));
    expect(refused.body).toMatchObject({ details: { reason: "coupon_used_up" } });
  });

  it("limits uses per learner and checks again when they pay", async () => {
    const env = await setup();
    const first = await createProduct(env, ONE_TIME);
    const second = await createProduct(env, ONE_TIME);
    await createCoupon(env, {
      code: "FREEBIE",
      discountType: "percent",
      percentOff: 100,
      maxRedemptionsPerCustomer: 1,
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, first);
    await applyCode(env, sessionId, "FREEBIE");
    const checkouts = env.provider.checkouts.length;
    const granted = await startSession(env, sessionId, buyer);
    expect(granted.status).toBe(201);
    // Fully discounted: access without a payment gateway.
    expect(granted.body).toMatchObject({
      status: "paid",
      provider: "free",
      amountMinor: 0,
    });
    expect(env.provider.checkouts).toHaveLength(checkouts);
    const [membership] = await env.runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityId, first.productId));
    expect(membership?.status).toBe("active");
    const [payment] = await env.runtime.db.select().from(schema.storefrontPayments);
    expect(payment).toMatchObject({
      amountMinor: 0,
      couponCode: "FREEBIE",
      discountAmountMinor: 2500,
    });

    // Applied anonymously, the code is accepted; paying checks the learner.
    const again = await openSession(env, second);
    expect((await applyCode(env, again, "FREEBIE")).status).toBe(200);
    const refused = await startSession(env, again, buyer);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      details: { reason: "coupon_customer_limit_reached" },
    });
  });

  it("grants a fully discounted purchase no more often than the code allows", async () => {
    const env = await setup();
    const first = await createProduct(env, ONE_TIME);
    const second = await createProduct(env, ONE_TIME);
    const coupon = await createCoupon(env, {
      code: "LASTONE",
      discountType: "percent",
      percentOff: 100,
      maxRedemptions: 1,
    });
    const buyers = [await learner(env), await learner(env)];
    const sessions = [await openSession(env, first), await openSession(env, second)];
    for (const session of sessions) await applyCode(env, session, "LASTONE");
    const results = await Promise.all(
      sessions.map((session, index) => startSession(env, session, buyers[index]!)),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(results.find((result) => result.status === 409)?.body).toMatchObject({
      details: { reason: "coupon_used_up" },
    });
    expect(await env.runtime.db.select().from(schema.couponRedemptions)).toHaveLength(
      1,
    );
    const memberships = await env.runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityType, "product"));
    expect(memberships.map((row) => row.status)).toEqual(["active"]);

    const [row] = await env.runtime.db
      .select()
      .from(schema.coupons)
      .where(eq(schema.coupons.publicId, coupon.id));
    const use = { couponId: row!.id, schoolAccountId: memberships[0]!.schoolAccountId };
    await expect(assertCouponUsesLeft(env.runtime.db, use)).rejects.toThrow(
      "coupon_used_up",
    );
    await env.runtime.db
      .update(schema.coupons)
      .set({ maxRedemptions: 5, maxRedemptionsPerCustomer: 1 })
      .where(eq(schema.coupons.id, row!.id));
    await expect(assertCouponUsesLeft(env.runtime.db, use)).rejects.toThrow(
      "coupon_customer_limit_reached",
    );
    await assertCouponUsesLeft(env.runtime.db, { ...use, schoolAccountId: null });
  });

  it("discounts only the first subscription payment and accepts full-price renewals", async () => {
    const env = await setup();
    const { productId, planId } = await createProduct(env, MONTHLY);
    await createCoupon(env, {
      code: "FIRSTMONTH",
      discountType: "percent",
      percentOff: 40,
      duration: "once",
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, { productId, planId });
    const applied = await applyCode(env, sessionId, "firstmonth", buyer);
    expect(applied.body).toMatchObject({
      amountMinor: 1500,
      laterAmountMinor: 2500,
      coupon: { duration: "once" },
    });
    const checkout = await startSession(env, sessionId, buyer);
    expect(checkout.status).toBe(201);
    const checkoutId = (checkout.body as { id: string }).id;
    // The gateway charges the full price and applies the discount to the
    // first payment itself.
    expect(env.provider.checkouts.at(-1)).toMatchObject({
      paymentPlan: { amountMinor: 2500, kind: "subscription" },
      discount: { code: "FIRSTMONTH", amountOffMinor: 1000, payments: 1 },
    });

    expect(
      (
        await pay(env, "evt-first", {
          payment_id: "pi_first",
          amount: 1500,
          subscription_id: "sub_coupon",
          metadata: { courselit_checkout_id: checkoutId },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await pay(env, "evt-renewal", {
          payment_id: "pi_renewal",
          invoice_id: "in_renewal",
          amount: 2500,
          subscription_id: "sub_coupon",
        })
      ).status,
    ).toBe(200);
    const payments = await env.runtime.db.select().from(schema.storefrontPayments);
    expect(
      payments.map((row) => [
        row.providerPaymentId,
        row.amountMinor,
        row.discountAmountMinor,
      ]),
    ).toEqual([
      ["pi_first", 1500, 1000],
      ["pi_renewal", 2500, 0],
    ]);
    const redemptions = await env.runtime.db.select().from(schema.couponRedemptions);
    expect(redemptions).toHaveLength(1);
  });

  it("refuses a code that leaves less than the provider can charge", async () => {
    const env = await setup();
    const target = await createProduct(env, ONE_TIME);
    const almostAll = await createCoupon(env, {
      code: "ALMOST",
      discountType: "fixed",
      amountOffMinor: 2470,
    });
    await createCoupon(env, {
      code: "MOST",
      discountType: "fixed",
      amountOffMinor: 2450,
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, target);
    expect(await applyCode(env, sessionId, "ALMOST", buyer)).toMatchObject({
      status: 409,
      body: { details: { reason: "coupon_below_minimum" } },
    });
    expect((await applyCode(env, sessionId, "MOST", buyer)).status).toBe(200);

    // A code already on the checkout is checked again when paying, and taking
    // it off lets the learner go on.
    const [row] = await env.runtime.db
      .select()
      .from(schema.coupons)
      .where(eq(schema.coupons.publicId, almostAll.id));
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ couponId: row!.id });
    const checkouts = env.provider.checkouts.length;
    expect(await startSession(env, sessionId, buyer)).toMatchObject({
      status: 409,
      body: { details: { reason: "coupon_below_minimum" } },
    });
    expect(env.provider.checkouts).toHaveLength(checkouts);
    await env.runtime.db
      .update(schema.storefrontCheckoutSessions)
      .set({ couponId: null });
    expect(await startSession(env, sessionId, buyer)).toMatchObject({
      status: 201,
      body: { amountMinor: 2500 },
    });
  });

  it("refuses such a code on a community plan too", async () => {
    const env = await setup();
    const [community] = await env.runtime.db
      .update(schema.communities)
      .set({ enabled: true, autoAcceptMembers: true })
      .where(eq(schema.communities.schoolId, env.world.schoolA.id))
      .returning();
    const created = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: env.admin,
      body: ONE_TIME,
    });
    expect(created.status).toBe(201);
    await createCoupon(env, { code: "ALMOST", discountType: "percent", percentOff: 99 });
    const start = (couponCode?: string) =>
      learner(env).then((buyer) =>
        dispatch(env.runtime, {
          method: "POST",
          path: `/v1/learner/communities/${community!.publicId}/checkout`,
          headers: { ...buyer, "idempotency-key": `join-${couponCode}` },
          body: {
            planId: (created.body as { id: string }).id,
            couponCode,
            returnUrl: "http://localhost:3000/checkout",
          },
        }),
      );
    expect(await start("ALMOST")).toMatchObject({
      status: 409,
      body: { details: { reason: "coupon_below_minimum" } },
    });
    expect((await start()).status).toBe(201);
  });

  it("applies codes to community plans", async () => {
    const env = await setup();
    const [community] = await env.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, env.world.schoolA.id));
    await env.runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.id, community!.id));
    const communityPlan = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: env.admin,
      body: {
        name: "Lifetime",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 40,
        amountMinor: 4000,
      },
    });
    expect(communityPlan.status).toBe(201);
    const planId = (communityPlan.body as { id: string }).id;
    await createCoupon(env, {
      code: "MEMBERS",
      discountType: "percent",
      percentOff: 25,
      appliesTo: "selected",
      communityIds: [community!.publicId],
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, {
      communityId: community!.publicId,
      planId,
    });
    expect((await applyCode(env, sessionId, "MEMBERS", buyer)).body).toMatchObject({
      amountMinor: 3000,
    });
    const checkout = await startSession(env, sessionId, buyer);
    expect(checkout.status).toBe(201);
    expect(checkout.body).toMatchObject({ amountMinor: 3000, couponCode: "MEMBERS" });
    const checkoutId = (checkout.body as { id: string }).id;
    expect(
      (
        await pay(env, "evt-community", {
          payment_id: "pi_community",
          amount: 3000,
          metadata: { courselit_community_checkout_id: checkoutId },
        })
      ).status,
    ).toBe(200);
    const [payment] = await env.runtime.db.select().from(schema.communityPayments);
    expect(payment).toMatchObject({ couponCode: "MEMBERS", discountAmountMinor: 1000 });
    expect(await env.runtime.db.select().from(schema.couponRedemptions)).toHaveLength(
      1,
    );
  });

  it("refuses codes Razorpay can't express on recurring plans", async () => {
    const razorpay = Object.assign(new MemoryPaymentProvider(), {
      name: "razorpay" as const,
    });
    const env = await setup(razorpay as unknown as PaymentProvider);
    const { productId, planId } = await createProduct(env, MONTHLY);
    await createCoupon(env, { code: "FIRST", discountType: "percent", percentOff: 50 });
    await createCoupon(env, {
      code: "ALWAYS",
      discountType: "percent",
      percentOff: 50,
      duration: "forever",
    });
    const sessionId = await openSession(env, { productId, planId });
    expect((await applyCode(env, sessionId, "FIRST")).body).toMatchObject({
      details: { reason: "coupon_gateway_unsupported" },
    });
    expect((await applyCode(env, sessionId, "ALWAYS")).body).toMatchObject({
      amountMinor: 1250,
      laterAmountMinor: null,
    });
  });

  it("reports revenue less refunds and counts renewals of discounted subscriptions", async () => {
    const env = await setup();
    const oneTime = await createProduct(env, ONE_TIME);
    const monthly = await createProduct(env, MONTHLY);
    const code = await createCoupon(env, {
      code: "STATS",
      discountType: "percent",
      percentOff: 20,
    });

    await buyWithCode(env, oneTime, "STATS", "pi_partly_refunded");
    expect(
      (
        await paymentEvent(env, "evt-partial-refund", "payment.partially_refunded", {
          payment_id: "pi_partly_refunded",
          refunded_amount: 500,
        })
      ).status,
    ).toBe(200);

    await buyWithCode(env, oneTime, "STATS", "pi_refunded");
    expect(
      (
        await paymentEvent(env, "evt-refund", "payment.refunded", {
          payment_id: "pi_refunded",
        })
      ).status,
    ).toBe(200);

    await buyWithCode(env, monthly, "STATS", "pi_subscribed", {
      subscription_id: "sub_stats",
    });
    expect(
      (
        await pay(env, "evt-stats-renewal", {
          payment_id: "pi_stats_renewal",
          invoice_id: "in_stats_renewal",
          amount: 2500,
          subscription_id: "sub_stats",
        })
      ).status,
    ).toBe(200);

    // Each purchase is one use, refunded or not. Revenue is what was kept:
    // 2000 - 500 refunded, nothing from the full refund, and 2000 + 2500
    // from the subscription; the discount given counts only kept payments.
    expect((await getCoupon(env, code.id)).body).toMatchObject({
      redemptions: 3,
      revenueMinor: 6000,
      discountGivenMinor: 1000,
    });
  });

  it("checks the code again when the learner pays, but honours a checkout already started", async () => {
    const env = await setup();
    const target = await createProduct(env, ONE_TIME);
    const disabled = await createCoupon(env, {
      code: "PAUSED",
      discountType: "percent",
      percentOff: 20,
    });
    await createCoupon(env, {
      code: "LASTONE",
      discountType: "percent",
      percentOff: 20,
      maxRedemptions: 1,
    });

    // Disabled after the learner applied it.
    const buyer = await learner(env);
    const sessionId = await openSession(env, target);
    expect((await applyCode(env, sessionId, "PAUSED", buyer)).status).toBe(200);
    expect((await disableCoupon(env, disabled.id)).status).toBe(200);
    const refused = await startSession(env, sessionId, buyer);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "coupon_disabled" } });

    // Used up by someone else after the learner applied it.
    const slow = await learner(env);
    const slowSession = await openSession(env, target);
    expect((await applyCode(env, slowSession, "LASTONE", slow)).status).toBe(200);
    await buyWithCode(env, target, "LASTONE", "pi_lastone");
    const usedUp = await startSession(env, slowSession, slow);
    expect(usedUp.status).toBe(409);
    expect(usedUp.body).toMatchObject({ details: { reason: "coupon_used_up" } });

    // Once the gateway has the discounted price, the learner gets it even if
    // the code is disabled before the payment lands.
    const other = await createCoupon(env, {
      code: "INFLIGHT",
      discountType: "percent",
      percentOff: 20,
    });
    const payer = await learner(env);
    const inflight = await openSession(env, target);
    await applyCode(env, inflight, "INFLIGHT", payer);
    const started = await startSession(env, inflight, payer);
    expect(started.status).toBe(201);
    await disableCoupon(env, other.id);
    expect(
      (
        await pay(env, "evt-inflight", {
          payment_id: "pi_inflight",
          amount: 2000,
          metadata: { courselit_checkout_id: (started.body as { id: string }).id },
        })
      ).status,
    ).toBe(200);
    expect((await getCoupon(env, other.id)).body).toMatchObject({
      state: "disabled",
      redemptions: 1,
    });
  });

  it("applies a fixed amount only in the currency it was set in", async () => {
    const env = await setup();
    const target = await createProduct(env, ONE_TIME);
    await createCoupon(env, {
      code: "FIVEOFF",
      discountType: "fixed",
      amountOffMinor: 500,
    });
    await createCoupon(env, {
      code: "TENPCT",
      discountType: "percent",
      percentOff: 10,
    });
    await env.runtime.db
      .update(schema.schools)
      .set({ currency: "EUR" })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    const sessionId = await openSession(env, target);
    const refused = await applyCode(env, sessionId, "FIVEOFF");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      details: { reason: "coupon_not_applicable" },
    });
    expect((await applyCode(env, sessionId, "TENPCT")).body).toMatchObject({
      amountMinor: 2250,
    });
  });

  it("won't change the code once the learner has started paying", async () => {
    const env = await setup();
    const target = await createProduct(env, ONE_TIME);
    await createCoupon(env, { code: "FIRST", discountType: "percent", percentOff: 10 });
    await createCoupon(env, {
      code: "BETTER",
      discountType: "percent",
      percentOff: 50,
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, target);
    await applyCode(env, sessionId, "FIRST", buyer);
    expect((await startSession(env, sessionId, buyer)).status).toBe(201);

    const swapped = await applyCode(env, sessionId, "BETTER", buyer);
    expect(swapped.status).toBe(409);
    expect(swapped.body).toMatchObject({
      details: { reason: "checkout_session_started" },
    });
    const removed = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}/coupon`,
      headers: buyer,
    });
    expect(removed.status).toBe(409);
    expect(env.provider.checkouts.at(-1)?.paymentPlan.amountMinor).toBe(2250);
  });

  it("rate limits guessing codes per address", async () => {
    const env = await setup();
    const target = await createProduct(env, ONE_TIME);
    await createCoupon(env, { code: "REAL", discountType: "percent", percentOff: 10 });
    const sessionId = await openSession(env, target);
    const guesser = { [CLIENT_IP_HEADER]: "203.0.113.7" };
    for (let attempt = 0; attempt < 30; attempt += 1) {
      expect((await applyCode(env, sessionId, `GUESS${attempt}`, guesser)).status).toBe(
        404,
      );
    }
    // Even the right code is refused until the window passes.
    expect((await applyCode(env, sessionId, "REAL", guesser)).status).toBe(429);
    expect(
      (await applyCode(env, sessionId, "REAL", { [CLIENT_IP_HEADER]: "198.51.100.2" }))
        .status,
    ).toBe(200);
    env.clock.advance(15 * 60 * 1000 + 1);
    expect((await applyCode(env, sessionId, "REAL", guesser)).status).toBe(200);
  });

  it("charges nothing for a fully discounted first payment, then the full price", async () => {
    const env = await setup();
    const monthly = await createProduct(env, MONTHLY);
    await createCoupon(env, {
      code: "FIRSTFREE",
      discountType: "percent",
      percentOff: 100,
      duration: "once",
    });
    const buyer = await learner(env);
    const sessionId = await openSession(env, monthly);
    expect((await applyCode(env, sessionId, "FIRSTFREE", buyer)).body).toMatchObject({
      amountMinor: 0,
      laterAmountMinor: 2500,
    });
    const checkouts = env.provider.checkouts.length;
    const checkout = await startSession(env, sessionId, buyer);
    expect(checkout.status).toBe(201);
    // Later payments cost money, so the learner still subscribes through the
    // gateway, which takes the whole first payment off.
    expect(checkout.body).toMatchObject({ status: "pending", amountMinor: 0 });
    expect(env.provider.checkouts).toHaveLength(checkouts + 1);
    expect(env.provider.checkouts.at(-1)).toMatchObject({
      paymentPlan: { amountMinor: 2500, kind: "subscription" },
      discount: { code: "FIRSTFREE", amountOffMinor: 2500, payments: 1 },
    });
    const checkoutId = (checkout.body as { id: string }).id;
    expect(
      (
        await pay(env, "evt-free-first", {
          payment_id: "pi_free_first",
          amount: 0,
          subscription_id: "sub_free_first",
          metadata: { courselit_checkout_id: checkoutId },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await pay(env, "evt-free-renewal", {
          payment_id: "pi_free_renewal",
          invoice_id: "in_free_renewal",
          amount: 2500,
          subscription_id: "sub_free_first",
        })
      ).status,
    ).toBe(200);
    const payments = await env.runtime.db.select().from(schema.storefrontPayments);
    expect(
      payments.map((row) => [
        row.providerPaymentId,
        row.amountMinor,
        row.discountAmountMinor,
      ]),
    ).toEqual([
      ["pi_free_first", 0, 2500],
      ["pi_free_renewal", 2500, 0],
    ]);
    const [membership] = await env.runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityId, monthly.productId));
    expect(membership?.status).toBe("active");
  });
});

describe.serial("amounts beyond 32 bits (#1389)", () => {
  /** Rp30,000,000.00, in the hundredths a two-decimal currency is stored in. */
  const PRICE = 3_000_000_000;

  async function rupiahSetup() {
    const env = await setup();
    const changed = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/schools/${env.world.schoolA.publicId}`,
      headers: env.admin,
      body: { currency: "IDR" },
    });
    expect(changed.status).toBe(200);
    return env;
  }

  it("sells, discounts, refunds and reports a Rp30,000,000.00 course", async () => {
    const env = await rupiahSetup();
    const target = await createProduct(env, {
      name: "Bootcamp",
      type: "onetime",
      oneTimeAmount: 30_000_000,
    });
    const coupon = await createCoupon(env, {
      code: "EARLY",
      discountType: "fixed",
      amountOffMinor: 2_500_000_000,
    });
    const full = await buyWithCode(
      env,
      target,
      (await createCoupon(env, { code: "TINY", discountType: "fixed", amountOffMinor: 100 }))
        .code,
      "pi_full",
      { currency: "IDR" },
    );
    await buyWithCode(env, target, "EARLY", "pi_early", { currency: "IDR" });
    expect(env.provider.checkouts.map((input) => input.paymentPlan.amountMinor)).toEqual([
      PRICE - 100,
      500_000_000,
    ]);

    // Amounts come back as numbers, never as strings.
    const paid = await env.runtime.db.select().from(schema.storefrontPayments);
    expect(paid.map((payment) => payment.amountMinor).sort((a, b) => a - b)).toEqual([
      500_000_000,
      PRICE - 100,
    ]);
    const invoices = await env.runtime.db.select().from(schema.storefrontInvoices);
    expect(invoices.map((invoice) => invoice.amountMinor)).toContain(PRICE - 100);
    const items = await env.runtime.db.select().from(schema.checkoutItems);
    expect(items.map((item) => item.listAmountMinor)).toEqual([PRICE, PRICE]);
    expect((await getCoupon(env, coupon.id)).body).toMatchObject({
      amountOffMinor: 2_500_000_000,
      revenueMinor: 500_000_000,
      discountGivenMinor: 2_500_000_000,
    });

    const refunded = await paymentEvent(env, "evt-part", "payment.partially_refunded", {
      payment_id: "pi_full",
      amount: PRICE - 100,
      refunded_amount: 2_200_000_000,
      currency: "IDR",
      metadata: { courselit_checkout_id: full.checkoutId },
    });
    expect(refunded.status).toBe(200);
    const report = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/products/${target.productId}/analytics?range=7d`,
      headers: env.admin,
    });
    expect(report.status).toBe(200);
    const total = PRICE - 100 - 2_200_000_000 + 500_000_000;
    expect(JSON.stringify(report.body)).toContain(`"amountMinor":${total}`);

    const refund = await paymentEvent(env, "evt-all", "payment.refunded", {
      payment_id: "pi_full",
      amount: PRICE - 100,
      refunded_amount: PRICE - 100,
      currency: "IDR",
      metadata: { courselit_checkout_id: full.checkoutId },
    });
    expect(refund.status).toBe(200);
    const [payment] = await env.runtime.db
      .select()
      .from(schema.storefrontPayments)
      .where(eq(schema.storefrontPayments.amountMinor, PRICE - 100));
    expect(payment).toMatchObject({
      status: "refunded",
      refundedAmountMinor: PRICE - 100,
    });
  });

  it("sells a community plan at that price and counts it", async () => {
    const env = await rupiahSetup();
    const [community] = await env.runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.schoolId, env.world.schoolA.id))
      .returning();
    const plan = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: env.admin,
      body: {
        name: "Cohort",
        type: "subscription",
        subscriptionMonthlyAmount: 30_000_000,
        billingInterval: "month",
      },
    });
    expect(plan.status).toBe(201);
    expect(plan.body).toMatchObject({ amountMinor: PRICE });
    const buyer = await learner(env);
    const checkout = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/checkout`,
      headers: { ...buyer, "idempotency-key": "rupiah-join" },
      body: {
        planId: (plan.body as { id: string }).id,
        returnUrl: "http://localhost:3000/checkout",
      },
    });
    expect(checkout.status).toBe(201);
    const paid = await pay(env, "evt-cohort", {
      payment_id: "pi_cohort",
      subscription_id: "sub_cohort",
      amount: PRICE,
      currency: "IDR",
      metadata: { courselit_community_checkout_id: (checkout.body as { id: string }).id },
    });
    expect(paid.status).toBe(200);
    const [payment] = await env.runtime.db.select().from(schema.communityPayments);
    expect(payment).toMatchObject({ amountMinor: PRICE, status: "succeeded" });
    const report = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/communities/${community!.publicId}/analytics?range=7d`,
      headers: env.admin,
    });
    expect(report.body).toMatchObject({
      revenue: { amountMinor: PRICE },
      mrr: { amountMinor: PRICE },
    });
  });

  it("refuses a fixed discount above the limit, and stores one at it", async () => {
    const env = await rupiahSetup();
    const add = (code: string, amountOffMinor: number) =>
      dispatch(env.runtime, {
        method: "POST",
        path: "/v1/coupons",
        headers: env.admin,
        body: { code, discountType: "fixed", amountOffMinor },
      });
    expect((await add("MOST", 999_999_999_999)).status).toBe(201);
    const refused = await add("MORE", 1_000_000_000_000);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ details: { reason: "coupon_amount_too_large" } });
  });
});
