import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const clock = freezeRuntimeClock(new Date("2026-03-05T00:00:00.000Z"));
let runtime: Awaited<ReturnType<typeof createPgliteRuntime>>;
let world: Awaited<ReturnType<typeof seedWorld>>;
let staff: Record<string, string>;
let learner: Record<string, string>;

async function course(title: string, plans: Array<Record<string, unknown>>) {
  const created = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: staff,
    body: { title },
  });
  const id = (created.body as { id: string }).id;
  const planIds: string[] = [];
  for (const plan of plans) {
    const added = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${id}/plans`,
      headers: staff,
      body: plan,
    });
    expect(added.status).toBe(201);
    planIds.push((added.body as { id: string }).id);
  }
  await runtime.db
    .update(schema.products)
    .set({ status: "published" })
    .where(eq(schema.products.publicId, id));
  return { id, planIds };
}

const enrol = (productId: string) =>
  dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/memberships",
    headers: learner,
    body: { productId },
  });

const memberships = (productId: string) =>
  runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.entityId, productId));

const FREE = { name: "Free access", kind: "free", amountMinor: 0 };
const PAID = { name: "Lifetime", kind: "one_time", amountMinor: 5000 };

describe.serial("learners enrolling themselves", () => {
  beforeAll(async () => {
    runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    world = await seedWorld(runtime, clock);
    staff = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: {},
      body: {
        schoolId: world.schoolA.publicId,
        email: "enrols@example.com",
        password: "learner-password-1",
        name: "Enrols",
      },
    });
    learner = {
      cookie: signedUp.headers!["Set-Cookie"]!.split(";", 1)[0]!,
      "x-school-id": world.schoolA.publicId,
    };
  });
  afterAll(() => runtime.close());

  it("sends them to checkout for a product that is only sold", async () => {
    const { id } = await course("Paid only", [PAID]);
    expect(await enrol(id)).toMatchObject({
      status: 409,
      body: { details: { reason: "checkout_required" } },
    });
    expect(await memberships(id)).toEqual([]);
  });

  it("enrols them on the free plan, also when paid plans exist", async () => {
    const { id, planIds } = await course("Free and paid", [PAID, FREE]);
    expect((await enrol(id)).status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "active", paymentPlanId: planIds[1] },
    ]);
  });

  it("enrols them in a product without plans", async () => {
    const { id } = await course("No plans", []);
    expect((await enrol(id)).status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "active", paymentPlanId: null },
    ]);
  });

  it("sends them to checkout for a product only paid community plans include", async () => {
    const { id } = await course("In the community", []);
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    const plan = async (body: Record<string, unknown>) => {
      const added = await dispatch(runtime, {
        method: "POST",
        path: `/v1/communities/${community!.publicId}/plans`,
        headers: staff,
        body: { ...body, includedProducts: [id] },
      });
      expect(added.status).toBe(201);
      return added.body as { id: string };
    };
    const paid = await plan({ ...PAID, name: "Members" });
    expect(await enrol(id)).toMatchObject({
      status: 409,
      body: { details: { reason: "checkout_required" } },
    });
    // A free community plan with the product means it can be had for nothing.
    const free = await plan({ ...FREE, name: "Free members" });
    expect((await enrol(id)).status).toBe(201);
    await runtime.db
      .update(schema.storefrontPlans)
      .set({ status: "archived" })
      .where(inArray(schema.storefrontPlans.publicId, [paid.id, free.id]));
  });

  it("leaves access they already have as it is", async () => {
    const { id } = await course("Bought before", []);
    expect((await enrol(id)).status).toBe(201);
    const plan = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${id}/plans`,
      headers: staff,
      body: PAID,
    });
    expect(plan.status).toBe(201);
    const before = await memberships(id);
    expect((await enrol(id)).status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "active", paymentPlanId: before[0]!.paymentPlanId },
    ]);
  });

  it("leaves nothing of an unpaid checkout behind", async () => {
    const { id, planIds } = await course("Changed their mind", [FREE, PAID]);
    const checkout = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...learner, "idempotency-key": "changed-mind" },
      body: { planId: planIds[1] },
    });
    expect(checkout.status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "pending", paymentPlanId: planIds[1] },
    ]);
    expect((await enrol(id)).status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "active", paymentPlanId: planIds[0], sessionId: null, subscriptionId: null },
    ]);
  });

  it("keeps out a learner staff turned away", async () => {
    const { id } = await course("Turned away", [FREE]);
    expect((await enrol(id)).status).toBe(201);
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "rejected" })
      .where(eq(schema.learnerMemberships.entityId, id));
    expect(await enrol(id)).toMatchObject({
      status: 409,
      body: { details: { reason: "membership_rejected" } },
    });
    expect(await memberships(id)).toMatchObject([{ status: "rejected" }]);
  });

  const grant = (productId: string, email: string) =>
    dispatch(runtime, {
      method: "POST",
      path: "/v1/memberships",
      headers: staff,
      body: { productId, email },
    });

  it("lets staff give access to a product that is only sold", async () => {
    const { id } = await course("Paid only, given", [PAID]);
    expect(await grant(id, "paid-elsewhere@example.com")).toMatchObject({
      status: 201,
      body: { status: "active", paymentPlanId: null, subscriptionId: null },
    });
    const [membership] = await memberships(id);
    expect(membership).toMatchObject({
      status: "active",
      paymentPlanId: null,
      subscriptionId: null,
      sessionId: null,
    });
    // No sale: no checkout, payment, invoice or purchase.
    expect(await runtime.db.select().from(schema.storefrontPayments)).toEqual([]);
    const purchases = await runtime.db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.entityId, id));
    expect(purchases.map((activity) => activity.type)).toEqual(["enrolled"]);
    // Learners themselves still have to pay.
    expect(await enrol(id)).toMatchObject({
      status: 409,
      body: { details: { reason: "checkout_required" } },
    });
  });

  it("takes over from a learner's unpaid checkout when staff give access", async () => {
    const { id, planIds } = await course("Given instead", [PAID]);
    const checkout = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...learner, "idempotency-key": "given-instead" },
      body: { planId: planIds[0] },
    });
    expect(checkout.status).toBe(201);
    expect((await grant(id, "enrols@example.com")).status).toBe(201);
    expect(await memberships(id)).toMatchObject([
      { status: "active", paymentPlanId: null, sessionId: null },
    ]);
  });

  it("doesn't let staff's grant bring back a learner they turned away", async () => {
    const { id } = await course("Turned away, paid", [PAID]);
    expect((await grant(id, "enrols@example.com")).status).toBe(201);
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "rejected" })
      .where(eq(schema.learnerMemberships.entityId, id));
    expect(await grant(id, "enrols@example.com")).toMatchObject({
      status: 409,
      body: { details: { reason: "membership_rejected" } },
    });
  });
});
