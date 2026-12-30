import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  type PaymentCheckoutInput,
  paymentProviderFromSettings,
  stripeCheckoutSessionParams,
} from "./payments.js";
import { listAuditEvents } from "./audit-log.js";
import { orderBumpMetric } from "./product-analytics.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const admin = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  return { clock, runtime, world, admin, provider };
}

type Env = Awaited<ReturnType<typeof setUp>>;

const oneTime = (amountMinor: number) => ({
  name: "Lifetime",
  kind: "one_time",
  amountMinor,
  providerProductId: `pdt_${amountMinor}`,
});

async function product(env: Env, title: string, amountMinor: number) {
  const created = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: env.admin,
    body: { kind: "course", title, description: "" },
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  const plan = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: env.admin,
    body: oneTime(amountMinor),
  });
  expect(plan.status).toBe(201);
  await ensureLiveLesson(env.runtime, productId);
  const published = await dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: env.admin,
    body: { status: "published" },
  });
  expect(published.status).toBe(200);
  return { productId, planId: (plan.body as { id: string }).id };
}

/** A $50 course whose checkout offers a $25 workbook for $19. */
async function courseWithBump(env: Env, bump: Record<string, unknown> = {}) {
  const course = await product(env, "Course", 5000);
  const workbook = await product(env, "Workbook", 2500);
  const set = await dispatch(env.runtime, {
    method: "PUT",
    path: `/v1/plans/${course.planId}/order-bump`,
    headers: env.admin,
    body: {
      addOnProductId: workbook.productId,
      specialAmountMinor: 1900,
      headline: "Add the workbook",
      ...bump,
    },
  });
  expect(set.status).toBe(200);
  return { course, workbook };
}

let learnerCount = 0;
async function learner(env: Env) {
  learnerCount += 1;
  const email = `bump-learner-${learnerCount}@example.com`;
  const signedUp = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: {},
    body: {
      schoolId: env.world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: "Learner",
    },
  });
  expect(signedUp.status).toBe(201);
  const cookie = (signedUp.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!;
  const [account] = await env.runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.email, email));
  return {
    headers: { cookie, "x-school-id": env.world.schoolA.publicId },
    accountId: account!.id,
    email,
  };
}

type Session = {
  id: string;
  amountMinor: number;
  subtotalAmountMinor: number;
  discountAmountMinor: number;
  orderBump: {
    id: string;
    headline: string | null;
    product: { id: string; title: string };
    listAmountMinor: number;
    amountMinor: number;
    selected: boolean;
  } | null;
  items: Array<{ kind: string; title: string; amountMinor: number; discountAmountMinor: number }>;
};

const sessionsPath = (env: Env) => `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`;

async function openSession(
  env: Env,
  target: { productId: string; planId: string },
  headers: Record<string, string> = {},
) {
  const opened = await dispatch(env.runtime, {
    method: "POST",
    path: sessionsPath(env),
    headers,
    body: target,
  });
  expect(opened.status).toBe(201);
  return opened.body as Session;
}

function getSession(env: Env, sessionId: string, headers: Record<string, string> = {}) {
  return dispatch(env.runtime, {
    method: "GET",
    path: `${sessionsPath(env)}/${sessionId}`,
    headers,
  });
}

function tick(env: Env, sessionId: string, headers: Record<string, string> = {}) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `${sessionsPath(env)}/${sessionId}/order-bump`,
    headers,
    body: {},
  });
}

function untick(env: Env, sessionId: string, headers: Record<string, string> = {}) {
  return dispatch(env.runtime, {
    method: "DELETE",
    path: `${sessionsPath(env)}/${sessionId}/order-bump`,
    headers,
  });
}

async function createCode(env: Env, body: Record<string, unknown>) {
  const created = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/coupons",
    headers: env.admin,
    body,
  });
  expect(created.status).toBe(201);
  return created.body as { id: string };
}

function applyCode(
  env: Env,
  sessionId: string,
  code: string,
  headers: Record<string, string> = {},
) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `${sessionsPath(env)}/${sessionId}/coupon`,
    headers,
    body: { code },
  });
}

function start(env: Env, sessionId: string, headers: Record<string, string>) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `/v1/learner/checkout-sessions/${sessionId}/checkout`,
    headers,
    body: { returnUrl: "http://localhost:3000/checkout" },
  });
}

function paymentEvent(env: Env, id: string, type: string, data: Record<string, unknown>) {
  return dispatch(env.runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": id },
    rawBody: JSON.stringify({ type, data: { currency: "USD", ...data } }),
  });
}

async function membership(env: Env, accountId: string, productId: string) {
  const [row] = await env.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, productId),
      ),
    );
  return row ?? null;
}

async function itemsOf(env: Env, checkoutPublicId: string) {
  const [attempt] = await env.runtime.db
    .select()
    .from(schema.storefrontCheckoutAttempts)
    .where(eq(schema.storefrontCheckoutAttempts.publicId, checkoutPublicId));
  const items = await env.runtime.db
    .select()
    .from(schema.checkoutItems)
    .where(eq(schema.checkoutItems.storefrontCheckoutId, attempt!.id));
  return { attempt: attempt!, items };
}

/** Tick the add-on, start the checkout and pay what CourseLit asks for. */
async function buyWithBump(env: Env, course: { productId: string; planId: string }) {
  const buyer = await learner(env);
  const session = await openSession(env, course);
  expect((await tick(env, session.id, buyer.headers)).status).toBe(200);
  const started = await start(env, session.id, buyer.headers);
  expect(started.status).toBe(201);
  const checkout = started.body as { id: string; amountMinor: number };
  return { buyer, sessionId: session.id, checkout };
}

describe.serial("order bump at checkout", () => {
  it("shows the offer, and ticking it re-quotes the session", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);

    const opened = await openSession(env, course);
    expect(opened.orderBump).toMatchObject({
      headline: "Add the workbook",
      product: { id: workbook.productId, title: "Workbook" },
      listAmountMinor: 2500,
      amountMinor: 1900,
      selected: false,
    });
    expect(opened.amountMinor).toBe(5000);
    expect(opened.items).toEqual([
      expect.objectContaining({ kind: "main", title: "Course", amountMinor: 5000 }),
    ]);
    const [shown] = await env.runtime.db
      .select()
      .from(schema.storefrontCheckoutSessions)
      .where(eq(schema.storefrontCheckoutSessions.publicId, opened.id));
    expect(shown!.orderBumpShownAt).not.toBeNull();

    const ticked = (await tick(env, opened.id)).body as Session;
    expect(ticked.orderBump?.selected).toBe(true);
    expect(ticked.amountMinor).toBe(6900);
    expect(ticked.subtotalAmountMinor).toBe(6900);
    expect(ticked.items).toEqual([
      expect.objectContaining({ kind: "main", amountMinor: 5000 }),
      expect.objectContaining({ kind: "add_on", title: "Workbook", amountMinor: 1900 }),
    ]);
    expect(((await getSession(env, opened.id)).body as Session).amountMinor).toBe(6900);

    const unticked = (await untick(env, opened.id)).body as Session;
    expect(unticked.orderBump?.selected).toBe(false);
    expect(unticked.amountMinor).toBe(5000);
  });

  it("applies a discount code to the plan only", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    for (const [code, percentOff] of [
      ["HALF", 50],
      ["ALL", 100],
    ] as const) {
      const created = await dispatch(env.runtime, {
        method: "POST",
        path: "/v1/coupons",
        headers: env.admin,
        body: { code, discountType: "percent", percentOff },
      });
      expect(created.status).toBe(201);
    }

    const session = await openSession(env, course);
    await tick(env, session.id);
    const half = await dispatch(env.runtime, {
      method: "POST",
      path: `${sessionsPath(env)}/${session.id}/coupon`,
      headers: {},
      body: { code: "HALF" },
    });
    expect(half.body).toMatchObject({
      subtotalAmountMinor: 6900,
      discountAmountMinor: 2500,
      amountMinor: 4400,
    });

    // The plan costs nothing with the code, but the add-on still does: the
    // checkout goes to the gateway and records the plan's discount only.
    const buyer = await learner(env);
    const free = await openSession(env, course);
    await tick(env, free.id, buyer.headers);
    await dispatch(env.runtime, {
      method: "POST",
      path: `${sessionsPath(env)}/${free.id}/coupon`,
      headers: buyer.headers,
      body: { code: "ALL" },
    });
    const started = await start(env, free.id, buyer.headers);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({
      provider: "stripe",
      status: "pending",
      amountMinor: 1900,
      subtotalAmountMinor: 6900,
      discountAmountMinor: 5000,
    });
    const sent = env.provider.checkouts.at(-1)!;
    expect(sent.paymentPlan.amountMinor).toBe(0);
    expect(sent.addOn).toEqual({ title: "Workbook", amountMinor: 1900 });

    const checkoutId = (started.body as { id: string }).id;
    expect(
      (
        await paymentEvent(env, "evt-free-main", "payment.succeeded", {
          payment_id: "pi_free_main",
          amount: 1900,
          metadata: { courselit_checkout_id: checkoutId },
        })
      ).status,
    ).toBe(200);
    const [payment] = await env.runtime.db
      .select()
      .from(schema.storefrontPayments)
      .where(eq(schema.storefrontPayments.providerPaymentId, "pi_free_main"));
    expect(payment).toMatchObject({ couponCode: "ALL", discountAmountMinor: 5000 });
  });

  it("charges both items, grants both on payment and revokes both on refund", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const { buyer, checkout } = await buyWithBump(env, course);
    expect(checkout.amountMinor).toBe(6900);

    const sent = env.provider.checkouts.at(-1)!;
    expect(sent.paymentPlan.amountMinor).toBe(5000);
    expect(sent.addOn).toEqual({ title: "Workbook", amountMinor: 1900 });
    expect(sent.metadata.courselit_add_on_product_id).toBe(workbook.productId);

    const { items } = await itemsOf(env, checkout.id);
    expect(items.map((item) => [item.role, item.amountMinor, item.listAmountMinor])).toEqual(
      expect.arrayContaining([
        ["main", 5000, 5000],
        ["add_on", 1900, 2500],
      ]),
    );
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe(
      "pending",
    );

    // The creator changes the price while the learner is on the payment
    // page: what they were asked to pay is still accepted.
    await dispatch(env.runtime, {
      method: "PUT",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: env.admin,
      body: { addOnProductId: workbook.productId, specialAmountMinor: 900 },
    });

    for (const attempt of [1, 2]) {
      const paid = await paymentEvent(env, `evt-paid-${attempt}`, "payment.succeeded", {
        payment_id: "pi_bump",
        amount: 6900,
        metadata: { courselit_checkout_id: checkout.id },
      });
      expect(paid.status).toBe(200);
    }
    expect((await membership(env, buyer.accountId, course.productId))?.status).toBe("active");
    const addOn = await membership(env, buyer.accountId, workbook.productId);
    expect(addOn?.status).toBe("active");
    const after = await itemsOf(env, checkout.id);
    expect(after.items.find((item) => item.role === "add_on")?.membershipId).toBe(addOn!.id);
    const purchases = await env.runtime.db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.type, "purchased"));
    expect(purchases.map((row) => row.entityId).sort()).toEqual(
      [course.productId, workbook.productId].sort(),
    );
    // Each purchase records its own share, so together they make the payment.
    expect(
      Object.fromEntries(
        purchases.map((row) => [row.entityId, (row.metadata as { amountMinor: number }).amountMinor]),
      ),
    ).toEqual({ [course.productId]: 5000, [workbook.productId]: 1900 });

    // One receipt listing both items; one sale alert naming the add-on.
    const receipts = (await env.runtime.db.select().from(schema.integrationOutboxJobs))
      .map((job) => job.payload as SendSchoolEmailPayload)
      .filter((payload) => payload?.to === buyer.email && payload.idempotencyKey?.startsWith("receipt:"));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.subject).toStartWith("Your receipt for Course and Workbook");
    expect(receipts[0]!.text).toContain("Item: Course (Lifetime), $50.00");
    expect(receipts[0]!.text).toContain("Item: Workbook (Lifetime), $19.00");
    expect(receipts[0]!.text).toContain("Amount: $69.00");
    const alerts = await env.runtime.db
      .select({ title: schema.notifications.title, body: schema.notifications.body })
      .from(schema.notifications);
    expect(alerts.map((alert) => alert.body)).toContainEqual(
      expect.stringContaining("(Lifetime) and added Workbook, for $69.00 in total."),
    );

    const history = await dispatch(env.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: buyer.headers,
    });
    expect(history.status).toBe(200);
    expect((history.body as { items: Array<{ items: unknown }> }).items[0]!.items).toEqual([
      { kind: "main", title: "Course", planName: "Lifetime", amountMinor: 5000, discountAmountMinor: 0 },
      { kind: "add_on", title: "Workbook", planName: "Lifetime", amountMinor: 1900, discountAmountMinor: 0 },
    ]);

    // A partial refund keeps both.
    await paymentEvent(env, "evt-partial", "payment.partially_refunded", {
      payment_id: "pi_bump",
      refunded_amount: 1000,
    });
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe("active");

    await paymentEvent(env, "evt-refund", "payment.refunded", { payment_id: "pi_bump" });
    expect((await membership(env, buyer.accountId, course.productId))?.status).toBe("expired");
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe("expired");
    // Both refunds are in the audit log, once each (#1366).
    await paymentEvent(env, "evt-refund-again", "payment.refunded", { payment_id: "pi_bump" });
    expect(await paymentAudit(env, "storefront_payment")).toEqual([
      "storefront_payment.partially_refunded",
      "storefront_payment.refunded",
    ]);
  });

  it("keeps an add-on another order paid for when a duplicate order is refunded", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const buyer = await learner(env);
    // The same order in two tabs, and one for the workbook alone in a third.
    const open = async (target: { productId: string; planId: string }, bump: boolean) => {
      const session = await openSession(env, target);
      if (bump) {
        expect((await tick(env, session.id, buyer.headers)).status).toBe(200);
      }
      const started = await start(env, session.id, buyer.headers);
      expect(started.status).toBe(201);
      return (started.body as { id: string }).id;
    };
    const first = await open(course, true);
    const second = await open(course, true);
    const alone = await open(workbook, false);
    for (const [paymentId, checkoutId, amount] of [
      ["pi_first", first, 6900],
      ["pi_alone", alone, 2500],
      ["pi_second", second, 6900],
    ] as const) {
      const paid = await paymentEvent(env, `evt-${paymentId}`, "payment.succeeded", {
        payment_id: paymentId,
        amount,
        metadata: { courselit_checkout_id: checkoutId },
      });
      expect(paid.status).toBe(200);
    }
    const access = async () =>
      Promise.all(
        [course, workbook].map(
          async ({ productId }) =>
            (await membership(env, buyer.accountId, productId))?.status,
        ),
      );
    const refund = (paymentId: string) =>
      paymentEvent(env, `evt-refund-${paymentId}`, "payment.refunded", {
        payment_id: paymentId,
      });
    await refund("pi_second");
    expect(await access()).toEqual(["active", "active"]);
    await refund("pi_alone");
    expect(await access()).toEqual(["active", "active"]);
    await refund("pi_first");
    expect(await access()).toEqual(["expired", "expired"]);
  });

  it("reports the take rate and the add-on's revenue on the product's analytics", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    // Two learners see the offer and leave; one buys with the add-on.
    await openSession(env, course);
    await openSession(env, course);
    const { checkout } = await buyWithBump(env, course);
    const paid = await paymentEvent(env, "evt-analytics-paid", "payment.succeeded", {
      payment_id: "pi_analytics",
      amount: 6900,
      metadata: { courselit_checkout_id: checkout.id },
    });
    expect(paid.status).toBe(200);

    // Checkout deletes expired sessions; the offers they showed still count.
    await env.runtime.db.delete(schema.storefrontCheckoutSessions);

    const analytics = async (productId: string) => {
      const response = await dispatch(env.runtime, {
        method: "GET",
        path: `/v1/products/${productId}/analytics?range=7d`,
        headers: env.admin,
      });
      expect(response.status).toBe(200);
      return response.body as {
        sales: { amountMinor: number };
        orderBump: {
          shown: number;
          taken: number;
          takeRate: number | null;
          revenue: { amountMinor: number };
        } | null;
      };
    };
    const main = await analytics(course.productId);
    expect(main.orderBump).toMatchObject({
      shown: 3,
      taken: 1,
      revenue: { amountMinor: 1900 },
    });
    expect(main.orderBump!.takeRate).toBeCloseTo(1 / 3);
    // The course's own sales leave out the add-on's share.
    expect(main.sales.amountMinor).toBe(5000);

    // The school's audit log leaves these analytics records out.
    const recorded = await env.runtime.db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "checkout.order_bump_shown"));
    expect(recorded).toHaveLength(3);
    const log = await listAuditEvents(env.runtime.db, {
      schoolId: env.world.schoolA.id,
      limit: 100,
      includeBilling: true,
    });
    expect(log.ok).toBe(true);
    const actions = log.ok ? log.value.items.map((event) => event.action) : [];
    expect(actions.length).toBeGreaterThan(0);
    expect(actions).not.toContain("checkout.order_bump_shown");

    // The add-on product has no offer of its own.
    expect((await analytics(workbook.productId)).orderBump).toBeNull();

    // A refunded order bump no longer counts.
    await paymentEvent(env, "evt-analytics-refund", "payment.refunded", {
      payment_id: "pi_analytics",
    });
    expect((await analytics(course.productId)).orderBump).toMatchObject({
      shown: 3,
      taken: 0,
      takeRate: 0,
      revenue: { amountMinor: 0 },
    });
  });

  it("caps a fixed discount at the plan's price, never the add-on's", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    await createCode(env, { code: "TENOFF", discountType: "fixed", amountOffMinor: 1000 });
    await createCode(env, { code: "SIXTYOFF", discountType: "fixed", amountOffMinor: 6000 });

    const session = await openSession(env, course);
    await tick(env, session.id);
    expect((await applyCode(env, session.id, "TENOFF")).body).toMatchObject({
      subtotalAmountMinor: 6900,
      discountAmountMinor: 1000,
      amountMinor: 5900,
    });

    // $60 off a $50 plan takes $50 off; the $19 add-on is still charged.
    const buyer = await learner(env);
    const big = await openSession(env, course);
    await tick(env, big.id, buyer.headers);
    const applied = (await applyCode(env, big.id, "SIXTYOFF", buyer.headers)).body as Session;
    expect(applied).toMatchObject({ discountAmountMinor: 5000, amountMinor: 1900 });
    expect(applied.items).toEqual([
      expect.objectContaining({ kind: "main", amountMinor: 5000, discountAmountMinor: 5000 }),
      expect.objectContaining({ kind: "add_on", amountMinor: 1900, discountAmountMinor: 0 }),
    ]);
    const started = await start(env, big.id, buyer.headers);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ provider: "stripe", amountMinor: 1900 });
    const sent = env.provider.checkouts.at(-1)!;
    expect(sent.paymentPlan.amountMinor).toBe(0);
    expect(sent.addOn).toEqual({ title: "Workbook", amountMinor: 1900 });
  });

  it("checks a code against the plan being bought, not the add-on", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const other = await product(env, "Other course", 3000);
    await createCode(env, {
      code: "WORKBOOK",
      discountType: "percent",
      percentOff: 50,
      appliesTo: "selected",
      productIds: [workbook.productId],
    });
    await createCode(env, {
      code: "COURSEPLAN",
      discountType: "percent",
      percentOff: 50,
      appliesTo: "selected",
      planIds: [course.planId],
    });
    await createCode(env, {
      code: "OTHERPLAN",
      discountType: "percent",
      percentOff: 50,
      appliesTo: "selected",
      planIds: [other.planId],
    });

    const session = await openSession(env, course);
    await tick(env, session.id);
    for (const code of ["WORKBOOK", "OTHERPLAN"]) {
      const refused = await applyCode(env, session.id, code);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ details: { reason: "coupon_not_applicable" } });
    }
    expect(((await getSession(env, session.id)).body as Session).amountMinor).toBe(6900);
    expect((await applyCode(env, session.id, "COURSEPLAN")).body).toMatchObject({
      discountAmountMinor: 2500,
      amountMinor: 4400,
    });
  });

  it("keeps the price right when the code or the add-on changes in any order", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    await createCode(env, { code: "HALF", discountType: "percent", percentOff: 50 });
    await createCode(env, { code: "ALL", discountType: "percent", percentOff: 100 });

    const session = await openSession(env, course);
    const amount = async () =>
      ((await getSession(env, session.id)).body as Session).amountMinor;
    await tick(env, session.id);
    await applyCode(env, session.id, "HALF");
    expect(await amount()).toBe(4400);
    await untick(env, session.id);
    expect(await amount()).toBe(2500);
    await tick(env, session.id);
    expect(await amount()).toBe(4400);
    const removed = await dispatch(env.runtime, {
      method: "DELETE",
      path: `${sessionsPath(env)}/${session.id}/coupon`,
      headers: {},
    });
    expect(removed.status).toBe(200);
    expect(await amount()).toBe(6900);

    // A plan made free by the code is granted without a payment once the
    // add-on is unticked, and goes to the gateway while it is ticked.
    const buyer = await learner(env);
    const free = await openSession(env, course);
    await applyCode(env, free.id, "ALL", buyer.headers);
    await tick(env, free.id, buyer.headers);
    expect(((await getSession(env, free.id, buyer.headers)).body as Session).amountMinor).toBe(
      1900,
    );
    await untick(env, free.id, buyer.headers);
    const checkouts = env.provider.checkouts.length;
    const granted = await start(env, free.id, buyer.headers);
    expect(granted.status).toBe(201);
    expect(granted.body).toMatchObject({ provider: "free", status: "paid", amountMinor: 0 });
    expect(env.provider.checkouts).toHaveLength(checkouts);
  });

  it("counts a ticked add-on towards the smallest payment a code may leave", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    await createCode(env, { code: "NEARLY", discountType: "fixed", amountOffMinor: 4970 });
    const buyer = await learner(env);
    const session = await openSession(env, course);
    const belowMinimum = {
      status: 409,
      body: { details: { reason: "coupon_below_minimum" } },
    };
    expect(await applyCode(env, session.id, "NEARLY", buyer.headers)).toMatchObject(
      belowMinimum,
    );
    await tick(env, session.id, buyer.headers);
    expect((await applyCode(env, session.id, "NEARLY", buyer.headers)).status).toBe(200);
    await untick(env, session.id, buyer.headers);
    expect(await start(env, session.id, buyer.headers)).toMatchObject(belowMinimum);
    await tick(env, session.id, buyer.headers);
    expect((await start(env, session.id, buyer.headers)).status).toBe(201);
  });

  it("counts a purchase with an add-on as one use of a code", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    const second = await product(env, "Second course", 3000);
    const created = await createCode(env, {
      code: "ONCE",
      discountType: "percent",
      percentOff: 20,
      maxRedemptions: 2,
      maxRedemptionsPerCustomer: 1,
    });

    const buyer = await learner(env);
    const session = await openSession(env, course);
    await tick(env, session.id, buyer.headers);
    await applyCode(env, session.id, "ONCE", buyer.headers);
    const started = await start(env, session.id, buyer.headers);
    expect(started.body).toMatchObject({ amountMinor: 5900, discountAmountMinor: 1000 });
    const checkoutId = (started.body as { id: string }).id;
    expect(
      (
        await paymentEvent(env, "evt-once", "payment.succeeded", {
          payment_id: "pi_once",
          amount: 5900,
          metadata: { courselit_checkout_id: checkoutId },
        })
      ).status,
    ).toBe(200);
    const [payment] = await env.runtime.db
      .select()
      .from(schema.storefrontPayments)
      .where(eq(schema.storefrontPayments.providerPaymentId, "pi_once"));
    expect(payment).toMatchObject({ couponCode: "ONCE", discountAmountMinor: 1000 });
    const stats = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/coupons/${created.id}`,
      headers: env.admin,
    });
    expect(stats.body).toMatchObject({
      redemptions: 1,
      revenueMinor: 5900,
      discountGivenMinor: 1000,
      state: "active",
    });

    // The same learner can't use it again, add-on or not.
    const again = await openSession(env, second);
    expect((await applyCode(env, again.id, "ONCE")).status).toBe(200);
    const refused = await start(env, again.id, buyer.headers);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      details: { reason: "coupon_customer_limit_reached" },
    });
  });

  it("splits a partial refund across the plan and the add-on in analytics", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const { buyer, checkout } = await buyWithBump(env, course);
    await paymentEvent(env, "evt-split-paid", "payment.succeeded", {
      payment_id: "pi_split",
      amount: 6900,
      metadata: { courselit_checkout_id: checkout.id },
    });
    // $6.90 back: a tenth of the payment, so a tenth of each item.
    await paymentEvent(env, "evt-split-partial", "payment.partially_refunded", {
      payment_id: "pi_split",
      refunded_amount: 690,
    });
    expect((await membership(env, buyer.accountId, course.productId))?.status).toBe("active");
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe("active");

    const response = await dispatch(env.runtime, {
      method: "GET",
      path: `/v1/products/${course.productId}/analytics?range=7d`,
      headers: env.admin,
    });
    expect(response.body).toMatchObject({
      sales: { amountMinor: 4500 },
      orderBump: { taken: 1, revenue: { amountMinor: 1710 } },
    });
  });

  it("takes the add-on back when the payment fails", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const { buyer, checkout } = await buyWithBump(env, course);
    await paymentEvent(env, "evt-failed", "payment.failed", {
      payment_id: "pi_failed",
      metadata: { courselit_checkout_id: checkout.id },
    });
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe(
      "payment_failed",
    );
  });

  it("keeps paid access when another open checkout for the same items fails", async () => {
    for (const paidFirst of [true, false]) {
      const env = await setUp();
      const { course, workbook } = await courseWithBump(env);
      const buyer = await learner(env);
      const started: string[] = [];
      let amount = 0;
      for (let i = 0; i < 2; i += 1) {
        const session = await openSession(env, course, buyer.headers);
        expect((await tick(env, session.id, buyer.headers)).status).toBe(200);
        const response = await start(env, session.id, buyer.headers);
        expect(response.status).toBe(201);
        const body = response.body as { id: string; amountMinor: number };
        started.push(body.id);
        amount = body.amountMinor;
      }
      // Either the first or the second checkout pays; the other then fails.
      const [paid, failed] = paidFirst ? started : [started[1]!, started[0]!];
      await paymentEvent(env, `evt-paid-${paidFirst}`, "payment.succeeded", {
        payment_id: `pi_paid_${paidFirst}`,
        amount,
        metadata: { courselit_checkout_id: paid },
      });
      await paymentEvent(env, `evt-failed-${paidFirst}`, "payment.failed", {
        payment_id: `pi_failed_${paidFirst}`,
        metadata: { courselit_checkout_id: failed },
      });
      expect((await membership(env, buyer.accountId, course.productId))?.status).toBe("active");
      expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe("active");
    }
  });

  it("hides the offer from a learner who owns the add-on and refuses it at payment", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const owner = await learner(env);
    const bought = await start(
      env,
      (await openSession(env, workbook, owner.headers)).id,
      owner.headers,
    );
    expect(bought.status).toBe(201);
    await paymentEvent(env, "evt-owner", "payment.succeeded", {
      payment_id: "pi_owner",
      amount: 2500,
      metadata: { courselit_checkout_id: (bought.body as { id: string }).id },
    });

    const signedIn = await openSession(env, course, owner.headers);
    expect(signedIn.orderBump).toBeNull();

    // Ticked before signing in, then signed in as someone who owns it.
    const anonymous = await openSession(env, course);
    expect((await tick(env, anonymous.id)).status).toBe(200);
    expect(((await getSession(env, anonymous.id, owner.headers)).body as Session).orderBump).toBeNull();
    const refused = await start(env, anonymous.id, owner.headers);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      details: { reason: "order_bump_already_owned" },
    });
    expect(
      ((await tick(env, anonymous.id, owner.headers)).body as { details?: unknown }).details,
    ).toMatchObject({ reason: "order_bump_already_owned" });
  });

  it("refuses an offer switched off after it was ticked, and changes after payment started", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const buyer = await learner(env);
    const session = await openSession(env, course);
    await tick(env, session.id);
    await dispatch(env.runtime, {
      method: "PUT",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: env.admin,
      body: { addOnProductId: workbook.productId, enabled: false },
    });
    const refused = await start(env, session.id, buyer.headers);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "order_bump_unavailable" } });
    expect((await tick(env, session.id, buyer.headers)).body).toMatchObject({
      details: { reason: "order_bump_unavailable" },
    });

    // The buyer tried to pay, so only they can take it off now.
    expect((await untick(env, session.id)).body).toMatchObject({
      details: { reason: "checkout_session_already_claimed" },
    });
    expect((await untick(env, session.id, buyer.headers)).status).toBe(200);
    expect((await start(env, session.id, buyer.headers)).status).toBe(201);
    for (const response of [await tick(env, session.id), await untick(env, session.id)]) {
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ details: { reason: "checkout_session_started" } });
    }
  });

  it("sells an add-on with a community plan and takes it back on refund", async () => {
    const env = await setUp();
    const workbook = await product(env, "Workbook", 2500);
    const [community] = await env.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, env.world.schoolA.id));
    await env.runtime.db
      .update(schema.communities)
      .set({ enabled: true, autoAcceptMembers: true })
      .where(eq(schema.communities.id, community!.id));
    const plan = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: env.admin,
      body: { name: "Lifetime", type: "onetime", oneTimeAmount: 30 },
    });
    expect(plan.status).toBe(201);
    const planId = (plan.body as { id: string }).id;
    expect(
      (
        await dispatch(env.runtime, {
          method: "PUT",
          path: `/v1/community-plans/${planId}/order-bump`,
          headers: env.admin,
          body: { addOnProductId: workbook.productId },
        })
      ).status,
    ).toBe(200);

    const buyer = await learner(env);
    const opened = await dispatch(env.runtime, {
      method: "POST",
      path: sessionsPath(env),
      headers: {},
      body: { communityId: community!.publicId, planId },
    });
    expect(opened.status).toBe(201);
    const sessionId = (opened.body as Session).id;
    expect(((await tick(env, sessionId)).body as Session).amountMinor).toBe(5500);
    const started = await start(env, sessionId, buyer.headers);
    expect(started.status).toBe(201);
    const checkoutId = (started.body as { id: string }).id;
    expect(env.provider.checkouts.at(-1)!.addOn).toEqual({
      title: "Workbook",
      amountMinor: 2500,
    });

    const metadata = {
      courselit_checkout_id: checkoutId,
      courselit_community_checkout_id: checkoutId,
    };
    expect(
      (
        await paymentEvent(env, "evt-community-paid", "payment.succeeded", {
          payment_id: "pi_community_bump",
          amount: 5500,
          metadata,
        })
      ).status,
    ).toBe(200);
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe("active");

    await paymentEvent(env, "evt-community-partial", "payment.partially_refunded", {
      payment_id: "pi_community_bump",
      refunded_amount: 1000,
      metadata,
    });
    await paymentEvent(env, "evt-community-refund", "payment.refunded", {
      payment_id: "pi_community_bump",
      metadata,
    });
    expect((await membership(env, buyer.accountId, workbook.productId))?.status).toBe(
      "expired",
    );
    expect(await paymentAudit(env, "community_payment")).toEqual([
      "community_payment.partially_refunded",
      "community_payment.refunded",
    ]);
  });

  it("won't sell a product the community plan already includes", async () => {
    const env = await setUp();
    const workbook = await product(env, "Workbook", 2500);
    const [community] = await env.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, env.world.schoolA.id));
    await env.runtime.db
      .update(schema.communities)
      .set({ enabled: true, autoAcceptMembers: true })
      .where(eq(schema.communities.id, community!.id));
    const communityPlan = async (body: Record<string, unknown>) => {
      const created = await dispatch(env.runtime, {
        method: "POST",
        path: `/v1/communities/${community!.publicId}/plans`,
        headers: env.admin,
        body: { name: "Lifetime", type: "onetime", oneTimeAmount: 30, ...body },
      });
      expect(created.status).toBe(201);
      return (created.body as { id: string }).id;
    };
    const setBump = (planId: string) =>
      dispatch(env.runtime, {
        method: "PUT",
        path: `/v1/community-plans/${planId}/order-bump`,
        headers: env.admin,
        body: { addOnProductId: workbook.productId },
      });

    for (const body of [{ includedProducts: [workbook.productId] }, { includesAllProducts: true }]) {
      const refused = await setBump(await communityPlan(body));
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ details: { reason: "order_bump_add_on_included" } });
    }

    // The plan starts including the product after the offer was set up.
    const planId = await communityPlan({});
    expect((await setBump(planId)).status).toBe(200);
    const updated = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${planId}`,
      headers: env.admin,
      body: { includedProducts: [workbook.productId] },
    });
    expect(updated.status).toBe(200);
    const opened = await dispatch(env.runtime, {
      method: "POST",
      path: sessionsPath(env),
      headers: {},
      body: { communityId: community!.publicId, planId },
    });
    expect((opened.body as Session).orderBump).toBeNull();
  });

  it("counts the offer once while a learner switches plans", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    const other = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/products/${course.productId}/plans`,
      headers: env.admin,
      body: {
        name: "Monthly",
        kind: "subscription",
        amountMinor: 1000,
        billingInterval: "month",
        providerProductId: "pdt_monthly",
      },
    });
    expect(other.status).toBe(201);
    const otherPlan = { productId: course.productId, planId: (other.body as { id: string }).id };
    const shownCount = async () =>
      (
        await env.runtime.db
          .select({ id: schema.auditEvents.id })
          .from(schema.auditEvents)
          .where(eq(schema.auditEvents.action, "checkout.order_bump_shown"))
      ).length;

    const first = await learner(env);
    await openSession(env, course, first.headers);
    await openSession(env, otherPlan, first.headers);
    await openSession(env, course, first.headers);
    expect(await shownCount()).toBe(1);
    // Someone else, and visitors who haven't signed in, each count.
    await openSession(env, course, (await learner(env)).headers);
    await openSession(env, course);
    await openSession(env, course);
    expect(await shownCount()).toBe(4);
  });

  it("keeps a product sold only as an add-on from being deleted", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    const { checkout } = await buyWithBump(env, course);
    await paymentEvent(env, "evt-delete-guard", "payment.succeeded", {
      payment_id: "pi_delete_guard",
      amount: 6900,
      metadata: { courselit_checkout_id: checkout.id },
    });
    const deletion = await dispatch(env.runtime, {
      method: "DELETE",
      path: `/v1/products/${workbook.productId}`,
      headers: env.admin,
    });
    expect(deletion.status).toBe(409);
    expect(deletion.body).toMatchObject({ details: { reason: "product_financial_history" } });
    expect((await itemsOf(env, checkout.id)).items).toHaveLength(2);
  });

  it("deletes a product whose checkouts were never paid, once their payment pages have closed", async () => {
    const env = await setUp();
    const { course, workbook } = await courseWithBump(env);
    await buyWithBump(env, course);
    const remove = (productId: string) =>
      dispatch(env.runtime, {
        method: "DELETE",
        path: `/v1/products/${productId}`,
        headers: env.admin,
      });

    // The learner could still pay, for the course or its add-on.
    for (const { productId } of [course, workbook]) {
      const early = await remove(productId);
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({
        details: { reason: "product_checkout_open" },
      });
    }

    await env.runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({ updatedAt: new Date(env.clock.now().getTime() - 25 * 60 * 60 * 1000) });
    expect((await remove(workbook.productId)).status).toBe(200);
    expect((await remove(course.productId)).status).toBe(200);
    expect(await env.runtime.db.select().from(schema.storefrontInvoices)).toEqual([]);
  });

  it("lists every item of an order in the learner's data export", async () => {
    const env = await setUp();
    const { course } = await courseWithBump(env);
    const { buyer, checkout } = await buyWithBump(env, course);
    await paymentEvent(env, "evt-export", "payment.succeeded", {
      payment_id: "pi_export",
      amount: 6900,
      metadata: { courselit_checkout_id: checkout.id },
    });
    const [account] = await env.runtime.db
      .select({ publicId: schema.schoolAccounts.publicId })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, buyer.accountId));
    const exported = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/contacts/${account!.publicId}/data-export`,
      headers: env.admin,
      body: { format: "json" },
    });
    expect(exported.status).toBe(200);
    const sections = (
      exported.body as { data: { sections: Record<string, Array<Record<string, unknown>>> } }
    ).data.sections;
    expect(sections.orderItems).toEqual([
      expect.objectContaining({ orderId: checkout.id, kind: "main", title: "Course", amountMinor: 5000 }),
      expect.objectContaining({ orderId: checkout.id, kind: "add_on", title: "Workbook", amountMinor: 1900 }),
    ]);
  });
});

/** The audit log's refunds and disputes of payments of one kind. */
async function paymentAudit(env: Awaited<ReturnType<typeof setUp>>, resourceType: string) {
  const rows = await env.runtime.db
    .select({ action: schema.auditEvents.action })
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.resourceType, resourceType));
  return rows
    .map((row) => row.action)
    .filter((action) => !action.endsWith(".succeeded"))
    .sort();
}

describe("order bump gateway requests", () => {
  const input: PaymentCheckoutInput = {
    paymentPlan: {
      kind: "one_time",
      amountMinor: 5000,
      billingInterval: null,
      installmentCount: null,
      providerProductId: null,
    },
    addOn: { title: "Workbook", amountMinor: 1900 },
    product: { id: "prd_1", title: "Course" },
    schoolName: "School A",
    customer: { email: "learner@example.com", name: "Learner" },
    currency: "USD",
    locale: "en",
    returnUrl: "https://school.example/checkout",
    metadata: { courselit_checkout_id: "chk_1" },
  };

  it("sends Stripe one line per item", () => {
    const params = stripeCheckoutSessionParams(input);
    expect(params).toMatchObject({
      mode: "payment",
      "line_items[0][price_data][unit_amount]": 5000,
      "line_items[0][price_data][product_data][name]": "Course",
      "line_items[1][quantity]": 1,
      "line_items[1][price_data][unit_amount]": 1900,
      "line_items[1][price_data][product_data][name]": "Workbook",
    });
    expect(stripeCheckoutSessionParams({ ...input, addOn: undefined })).not.toHaveProperty(
      "line_items[1][quantity]",
    );
  });

  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("asks Razorpay for one order of the total", async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "order_1" }), { status: 200 });
    }) as typeof fetch;
    const razorpay = paymentProviderFromSettings({
      provider: "razorpay",
      razorpay: { keyId: "rzp_test", keySecret: "secret" },
    })!;
    await razorpay.createCheckout(input);
    expect(bodies[0]).toMatchObject({ amount: 6900, currency: "USD" });
  });
});

describe("order bump analytics figures", () => {
  const currentStart = new Date("2026-04-08T00:00:00.000Z");
  const previousStart = new Date("2026-04-01T00:00:00.000Z");
  const day = (date: string) => new Date(`${date}T12:00:00.000Z`);

  it("is left out for a product without an offer or activity", () => {
    expect(orderBumpMetric({ offered: false, shown: [], taken: [] }, currentStart, previousStart)).toBeNull();
    expect(
      orderBumpMetric(
        { offered: false, shown: [day("2026-03-20")], taken: [] },
        currentStart,
        previousStart,
      ),
    ).toBeNull();
  });

  it("keeps a removed offer's figures while it had activity", () => {
    expect(
      orderBumpMetric(
        { offered: false, shown: [day("2026-04-02")], taken: [] },
        currentStart,
        previousStart,
      ),
    ).toEqual({ shown: 0, taken: 0, takeRate: null, revenue: { amountMinor: 0, growth: 0 } });
  });

  it("caps the rate at 100% and compares revenue with the previous period", () => {
    // Shown last week, bought this week, twice.
    const metric = orderBumpMetric(
      {
        offered: true,
        shown: [day("2026-04-03"), day("2026-04-09")],
        taken: [
          { date: day("2026-04-09"), amountMinor: 1900 },
          { date: day("2026-04-10"), amountMinor: 1900 },
          { date: day("2026-04-02"), amountMinor: 1900 },
        ],
      },
      currentStart,
      previousStart,
    );
    expect(metric).toEqual({
      shown: 1,
      taken: 2,
      takeRate: 1,
      revenue: { amountMinor: 3800, growth: 100 },
    });
  });
});
