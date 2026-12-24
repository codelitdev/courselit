// Which school a payment provider's event belongs to, and how repeats of it
// are recognised, with each school signing with its own secret.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { webhookReferences } from "./payment-webhook-routing.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const NOW = new Date("2026-03-05T00:00:00.000Z");
const SECONDS = Math.floor(NOW.getTime() / 1000);
const AMOUNT = 2500;

describe("webhookReferences", () => {
  it("reads the metadata and ids of an event, and keeps payer notes apart", () => {
    const references = webhookReferences({
      event: "order.paid",
      payload: {
        payment: {
          entity: {
            id: "pay_1",
            order_id: "order_1",
            invoice_id: "inv_1",
            notes: { courselit_school_id: "sch_payer", payment_id: "pay_other" },
          },
        },
        order: {
          entity: {
            id: "order_1",
            notes: {
              courselit_school_id: "sch_seller",
              courselit_checkout_id: "chk_1",
            },
          },
        },
      },
    });
    expect(references).toEqual({
      schoolIds: ["sch_seller"],
      checkoutIds: ["chk_1"],
      payerSchoolIds: ["sch_payer"],
      payerCheckoutIds: [],
      providerIds: ["pay_1", "order_1"],
      invoiceIds: ["pay_1", "inv_1", "order_1"],
    });
  });

  it("finds a Stripe invoice's subscription metadata", () => {
    const references = webhookReferences({
      id: "evt_1",
      data: {
        object: {
          id: "in_1",
          parent: {
            subscription_details: {
              subscription: "sub_1",
              metadata: { courselit_school_id: "sch_1" },
            },
          },
        },
      },
    });
    expect(references.schoolIds).toEqual(["sch_1"]);
    expect(references.providerIds).toEqual(["evt_1", "in_1", "sub_1"]);
  });

  it("reads a fixed number of references from an oversized event", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, index) => [
        `k${index}`,
        { payment_id: `p${index}` },
      ]),
    );
    let deep: Record<string, unknown> = { payment_id: "bottom" };
    for (let level = 0; level < 5_000; level += 1) deep = { child: deep };
    const references = webhookReferences({ payment_id: "top", deep, wide });
    expect(references.providerIds).toHaveLength(50);
    expect(references.providerIds[0]).toBe("top");
    expect(references.providerIds).not.toContain("bottom");
    expect(webhookReferences("text")).toMatchObject({ providerIds: [], schoolIds: [] });
  });
});

const SECRETS = {
  a: { stripe: "whsec_a", razorpay: "rzp_whsec_a" },
  b: { stripe: "whsec_b", razorpay: "rzp_whsec_b" },
};

describe.serial("payment webhooks across schools", () => {
  let runtime: Runtime;
  let world: SeededWorld;
  const previousKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;

  beforeEach(async () => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY =
      "test-secret-that-is-at-least-thirty-two-characters";
    const clock = freezeRuntimeClock(NOW);
    runtime = await createPgliteRuntime({ clock });
    world = await seedWorld(runtime, clock);
    await configure(world.schoolA.id, "a");
    await configure(world.schoolB.id, "b");
  });

  afterEach(async () => {
    await runtime.close();
    if (previousKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = previousKey;
  });

  async function configure(schoolId: string, name: "a" | "b") {
    await runtime.db
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(
          JSON.stringify({
            provider: "stripe",
            stripe: { secretKey: `sk_${name}`, webhookSecret: SECRETS[name].stripe },
            razorpay: {
              keyId: `rzp_${name}`,
              keySecret: `rzp_secret_${name}`,
              webhookSecret: SECRETS[name].razorpay,
            },
          }),
        ),
      })
      .where(eq(schema.schools.id, schoolId));
  }

  /** A finished one-time purchase, recorded as its payment event left it. */
  async function recordSale(
    school: { id: string; publicId: string },
    entityType: "product" | "community",
    provider: "stripe" | "razorpay",
    providerPaymentId: string,
  ) {
    const { clock, db } = runtime;
    const userId = uuidv7(clock);
    const email = `${userId}@example.com`;
    await db
      .insert(schema.user)
      .values({
        id: userId,
        name: "Buyer",
        email,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
      });
    const [account] = await db
      .insert(schema.schoolAccounts)
      .values({
        id: uuidv7(clock),
        publicId: createPublicId("cnt", clock),
        schoolId: school.id,
        userId,
        email,
        displayName: "Buyer",
        createdAt: NOW,
        updatedAt: NOW,
      })
      .returning();
    let productId = "";
    let entityId = "";
    const [community] = await db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, school.id));
    if (entityType === "product") {
      const created = await dispatch(runtime, {
        method: "POST",
        path: "/v1/products",
        headers: { cookie: world.owner.sessionCookie, "x-school-id": school.publicId },
        body: { title: "Course" },
      });
      expect(created.status).toBe(201);
      entityId = (created.body as { id: string }).id;
      const [product] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.publicId, entityId));
      productId = product!.id;
    } else {
      entityId = community!.publicId;
    }
    const plan = {
      id: uuidv7(clock),
      publicId: createPublicId("pln", clock),
      schoolId: school.id,
      entityType,
      entityId,
      name: "Lifetime",
      kind: "one_time" as const,
      oneTimeAmount: 25,
      amountMinor: AMOUNT,
      createdBy: world.owner.id,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await db.insert(schema.storefrontPlans).values(plan);
    const attempt = {
      id: uuidv7(clock),
      publicId: createPublicId("chk", clock),
      schoolId: school.id,
      schoolAccountId: account!.id,
      planId: plan.id,
      provider,
      idempotencyKey: `sale-${providerPaymentId}`,
      status: "paid" as const,
      currency: "USD",
      amountMinor: AMOUNT,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const membership = {
      id: uuidv7(clock),
      publicId: createPublicId("lrm", clock),
      schoolId: school.id,
      schoolAccountId: account!.id,
      entityType,
      entityId,
      paymentPlanId: plan.publicId,
      status: "active" as const,
      sessionId: attempt.publicId,
      isIncludedInPlan: false,
      joiningReason: "",
      createdAt: NOW,
      updatedAt: NOW,
    };
    await db.insert(schema.learnerMemberships).values(membership);
    const payment = {
      id: uuidv7(clock),
      publicId: createPublicId("pay", clock),
      checkoutId: attempt.id,
      membershipId: membership.id,
      providerPaymentId,
      kind: "one_time" as const,
      status: "succeeded" as const,
      currency: "USD",
      amountMinor: AMOUNT,
      occurredAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    };
    if (entityType === "product") {
      await db
        .insert(schema.storefrontCheckoutAttempts)
        .values({ ...attempt, productId, membershipId: membership.id });
      await db.insert(schema.storefrontPayments).values(payment);
    } else {
      await db
        .insert(schema.communityCheckoutAttempts)
        .values({
          ...attempt,
          communityId: community!.id,
          membershipId: membership.id,
        });
      await db.insert(schema.communityPayments).values(payment);
    }
    return { membershipId: membership.id };
  }

  async function membershipStatus(id: string) {
    const [row] = await runtime.db
      .select({ status: schema.learnerMemberships.status })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, id));
    return row!.status;
  }

  function hmac(secret: string, value: string) {
    return createHmac("sha256", secret).update(value, "utf8").digest("hex");
  }

  function deliver(
    provider: "stripe" | "razorpay",
    signer: "a" | "b",
    event: unknown,
    at = SECONDS,
  ) {
    const rawBody = JSON.stringify(event);
    const secret = SECRETS[signer][provider];
    return dispatch(runtime, {
      method: "POST",
      path: `/v1/storefront/webhooks/${provider}`,
      headers:
        provider === "stripe"
          ? { "stripe-signature": `t=${at},v1=${hmac(secret, `${at}.${rawBody}`)}` }
          : { "x-razorpay-signature": hmac(secret, rawBody) },
      rawBody,
    });
  }

  const dispute = (paymentIntent: string, id = "evt_dispute") => ({
    id,
    type: "charge.dispute.created",
    created: SECONDS,
    data: { object: { id: "du_1", object: "dispute", payment_intent: paymentIntent } },
  });

  const razorpayRefund = (paymentId: string, notes: Record<string, string>) => ({
    entity: "event",
    event: "refund.processed",
    created_at: SECONDS,
    payload: {
      refund: { entity: { id: "rfnd_1", payment_id: paymentId, amount: AMOUNT } },
      payment: {
        entity: {
          id: paymentId,
          amount: AMOUNT,
          amount_refunded: AMOUNT,
          refund_status: "full",
          currency: "USD",
          notes,
        },
      },
    },
  });

  it("gives a Razorpay refund to the school that sold it, whatever the payment's notes say", async () => {
    const sale = await recordSale(world.schoolA, "product", "razorpay", "pay_sold");
    const refund = razorpayRefund("pay_sold", {
      courselit_school_id: world.schoolB.publicId,
    });
    expect(await deliver("razorpay", "a", refund)).toMatchObject({
      status: 200,
      body: { status: "processed" },
    });
    expect(await membershipStatus(sale.membershipId)).toBe("expired");
  });

  it("gives a dispute to the school whose secret signed it when two recorded the payment id", async () => {
    const elsewhere = await recordSale(world.schoolB, "product", "stripe", "pi_shared");
    const sale = await recordSale(world.schoolA, "community", "stripe", "pi_shared");
    expect(await deliver("stripe", "a", dispute("pi_shared"))).toMatchObject({
      status: 200,
      body: { status: "processed" },
    });
    expect(await membershipStatus(sale.membershipId)).toBe("expired");
    expect(await membershipStatus(elsewhere.membershipId)).toBe("active");
  });

  it("asks for a retry when no candidate school's secret matches", async () => {
    const sale = await recordSale(world.schoolB, "product", "stripe", "pi_b");
    expect((await deliver("stripe", "a", dispute("pi_b"))).status).toBe(401);
    expect(await membershipStatus(sale.membershipId)).toBe("active");
    expect(await runtime.db.select().from(schema.storefrontWebhookEvents)).toHaveLength(
      0,
    );
  });

  it("recognises a repeated event id within one school and provider only", async () => {
    const saleA = await recordSale(world.schoolA, "product", "stripe", "pi_a");
    const saleB = await recordSale(world.schoolB, "product", "stripe", "pi_b");
    expectProcessed(await deliver("stripe", "b", dispute("pi_b", "evt_same")));
    expectProcessed(await deliver("stripe", "a", dispute("pi_a", "evt_same")));
    expect(await membershipStatus(saleA.membershipId)).toBe("expired");
    expect(await membershipStatus(saleB.membershipId)).toBe("expired");
    expect(await deliver("stripe", "a", dispute("pi_a", "evt_same"))).toMatchObject({
      status: 200,
      body: { duplicate: true },
    });
    const events = await runtime.db.select().from(schema.storefrontWebhookEvents);
    expect(events.map((row) => row.schoolId).sort()).toEqual(
      [world.schoolA.id, world.schoolB.id].sort(),
    );
  });

  function expectProcessed(response: { status: number; body?: unknown }) {
    expect(response).toMatchObject({ status: 200, body: { status: "processed" } });
  }

  async function storeEvent(input: {
    schoolId: string | null;
    payload: string;
    status: "received" | "processed" | "failed";
    receivedAt?: Date;
  }) {
    await runtime.db.insert(schema.storefrontWebhookEvents).values({
      id: uuidv7(runtime.clock),
      schoolId: input.schoolId,
      provider: "stripe",
      providerEventId: "evt_dispute",
      eventType: "payment.disputed",
      payload: input.payload,
      status: input.status,
      receivedAt: input.receivedAt ?? NOW,
    });
  }

  it("recognises an event recorded before events carried their school", async () => {
    const sale = await recordSale(world.schoolA, "product", "stripe", "pi_a");
    const event = dispute("pi_a");
    await storeEvent({
      schoolId: null,
      payload: JSON.stringify(event),
      status: "processed",
    });
    expect(await deliver("stripe", "a", event)).toMatchObject({
      status: 200,
      body: { duplicate: true },
    });
    expect(await membershipStatus(sale.membershipId)).toBe("active");
  });

  it("processes an event whose id an unrelated earlier record holds", async () => {
    const sale = await recordSale(world.schoolA, "product", "stripe", "pi_a");
    await storeEvent({ schoolId: null, payload: "{}", status: "processed" });
    expectProcessed(await deliver("stripe", "a", dispute("pi_a")));
    expect(await membershipStatus(sale.membershipId)).toBe("expired");
  });

  it("retries a failed event recorded before events carried their school", async () => {
    const sale = await recordSale(world.schoolA, "product", "stripe", "pi_a");
    const event = dispute("pi_a");
    await storeEvent({
      schoolId: null,
      payload: JSON.stringify(event),
      status: "failed",
    });
    expectProcessed(await deliver("stripe", "a", event));
    expect(await membershipStatus(sale.membershipId)).toBe("expired");
  });

  it("processes an event again when its first delivery was cut short", async () => {
    const sale = await recordSale(world.schoolA, "product", "stripe", "pi_a");
    const event = dispute("pi_a");
    await storeEvent({
      schoolId: world.schoolA.id,
      payload: JSON.stringify(event),
      status: "received",
    });
    // It may still be running, so the provider is asked to come back.
    expect(await deliver("stripe", "a", event)).toMatchObject({
      status: 409,
      body: { details: { reason: "webhook_in_progress" } },
    });
    expect(await membershipStatus(sale.membershipId)).toBe("active");

    const later = new Date(NOW.getTime() + 10 * 60 * 1000);
    runtime.clock = freezeRuntimeClock(later);
    expectProcessed(
      await deliver("stripe", "a", event, Math.floor(later.getTime() / 1000)),
    );
    expect(await membershipStatus(sale.membershipId)).toBe("expired");
  });
});
