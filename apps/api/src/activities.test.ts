import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { ActivityType, getSchoolOverview, recordActivity } from "./activities.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

describe.serial("activities", () => {
  it("records one-time events idempotently and allows repeatable events", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const purchase = {
      schoolId: world.schoolA.id,
      actorId: "learner-1",
      type: ActivityType.PURCHASED,
      entityId: world.noteA.publicId,
      metadata: { amountMinor: 1250, currency: "USD", paymentId: "pay-1" },
    } as const;
    await recordActivity(runtime.db, purchase, clock);
    await recordActivity(runtime.db, purchase, clock);
    await recordActivity(runtime.db, {
      ...purchase,
      type: ActivityType.COMMUNITY_JOINED,
      entityId: "community-1",
    }, clock);
    await recordActivity(runtime.db, {
      ...purchase,
      type: ActivityType.COMMUNITY_JOINED,
      entityId: "community-1",
    }, clock);

    const rows = await runtime.db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.schoolId, world.schoolA.id));
    expect(rows.filter((row) => row.type === ActivityType.PURCHASED)).toHaveLength(1);
    expect(rows.filter((row) => row.type === ActivityType.COMMUNITY_JOINED)).toHaveLength(2);

    await runtime.close();
  });

  it("aggregates activity metrics for the admin overview", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const common = { schoolId: world.schoolA.id, actorId: "learner-1" };
    // A purchase event alone isn't money: sales come from succeeded payments.
    await recordActivity(runtime.db, {
      ...common,
      type: ActivityType.PURCHASED,
      entityId: world.noteA.publicId,
      metadata: { amountMinor: 7777 },
    }, clock);
    await insertPayments(runtime, world, clock, [
      { amountMinor: 1250, currency: "USD", status: "succeeded" },
      { amountMinor: 5000, currency: "USD", status: "refunded" },
      { amountMinor: 3000, currency: "EUR", status: "succeeded" },
    ]);
    // Customers are people with product access, free or paid, read from
    // memberships: a paid purchase records no ENROLLED activity, and an
    // enrolment activity alone isn't a customer.
    await recordActivity(runtime.db, { ...common, type: ActivityType.ENROLLED, entityId: world.noteA.publicId }, clock);
    const lastWeek = new Date("2026-02-25T10:00:00.000Z");
    const yesterday = new Date("2026-03-04T10:00:00.000Z");
    const buyer = await insertCustomer(runtime, world, clock, "paid@example.com", "active", yesterday);
    // The buyer's second product doesn't make them two customers.
    await insertMembership(runtime, world, clock, buyer, "prd_second_product", "active", yesterday);
    await insertCustomer(runtime, world, clock, "free@example.com", "active", yesterday);
    await insertCustomer(runtime, world, clock, "abandoned@example.com", "pending", yesterday);
    await insertCustomer(runtime, world, clock, "earlier@example.com", "expired", lastWeek);
    await recordActivity(runtime.db, { ...common, type: ActivityType.COMMUNITY_JOINED, entityId: "community-1" }, clock);
    await recordActivity(runtime.db, { ...common, type: ActivityType.NEWSLETTER_SUBSCRIBED, entityId: "contact-1" }, clock);

    const result = await getSchoolOverview(runtime.db, world.schoolA.id, "7d", clock);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.sales.amountMinor).toBe(1250);
      expect(result.value.sales.points).toHaveLength(7);
      // Two this week against one the week before.
      expect(result.value.customers).toEqual({ count: 2, growth: 100 });
      expect(result.value.communityMembers.count).toBe(1);
      expect(result.value.subscribers.count).toBe(1);
    }

    const response = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/overview?range=7d",
      headers: { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ sales: { amountMinor: 1250 }, customers: { count: 2 } });
    await runtime.close();
  });

  it("charts a sale on its day in the school's time zone (#1082)", async () => {
    // 1:30 AM on Dec 12 in Kolkata, still Dec 11 in UTC.
    const clock = freezeRuntimeClock(new Date("2026-12-11T20:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    await runtime.db
      .update(schema.schools)
      .set({ timeZone: "Asia/Calcutta" })
      .where(eq(schema.schools.id, world.schoolA.id));
    await insertPayments(runtime, world, clock, [
      // 12:34 AM on Dec 12 in Kolkata.
      { amountMinor: 2900, currency: "USD", status: "succeeded", occurredAt: new Date("2026-12-11T19:04:00.000Z") },
      // 11:00 PM on Dec 11 in Kolkata: yesterday there.
      { amountMinor: 1000, currency: "USD", status: "succeeded", occurredAt: new Date("2026-12-11T17:30:00.000Z") },
    ]);
    const today = await getSchoolOverview(runtime.db, world.schoolA.id, "1d", clock);
    if (!today.ok) throw new Error("overview refused");
    expect(today.value.sales.amountMinor).toBe(2900);
    expect(today.value.sales.points).toEqual([{ date: "2026-12-12", amountMinor: 2900 }]);
    const week = await getSchoolOverview(runtime.db, world.schoolA.id, "7d", clock);
    if (!week.ok) throw new Error("overview refused");
    expect(week.value.sales.points.slice(-2)).toEqual([
      { date: "2026-12-11", amountMinor: 1000 },
      { date: "2026-12-12", amountMinor: 2900 },
    ]);
    await runtime.close();
  });
});

/** A learner with a membership of the given state in noteA. */
async function insertCustomer(
  runtime: Awaited<ReturnType<typeof createPgliteRuntime>>,
  world: Awaited<ReturnType<typeof seedWorld>>,
  clock: ReturnType<typeof freezeRuntimeClock>,
  email: string,
  status: "active" | "pending" | "expired",
  date: Date,
) {
  const userId = uuidv7(clock);
  const accountId = uuidv7(clock);
  await runtime.db.insert(schema.user).values({
    id: userId,
    email,
    name: email,
    emailVerified: true,
    createdAt: date,
    updatedAt: date,
  });
  await runtime.db.insert(schema.schoolAccounts).values({
    id: accountId,
    publicId: createPublicId("sca", clock),
    schoolId: world.schoolA.id,
    userId,
    email,
    displayName: email,
    status: "active",
    createdAt: date,
    updatedAt: date,
  });
  await insertMembership(runtime, world, clock, accountId, world.noteA.publicId, status, date);
  return accountId;
}

async function insertMembership(
  runtime: Awaited<ReturnType<typeof createPgliteRuntime>>,
  world: Awaited<ReturnType<typeof seedWorld>>,
  clock: ReturnType<typeof freezeRuntimeClock>,
  accountId: string,
  productPublicId: string,
  status: "active" | "pending" | "expired",
  date: Date,
) {
  await runtime.db.insert(schema.learnerMemberships).values({
    id: uuidv7(clock),
    publicId: createPublicId("lrm", clock),
    schoolId: world.schoolA.id,
    schoolAccountId: accountId,
    entityType: "product",
    entityId: productPublicId,
    status,
    createdAt: date,
    updatedAt: date,
  });
}

/** One product checkout with the given payments, a day before the frozen clock. */
async function insertPayments(
  runtime: Awaited<ReturnType<typeof createPgliteRuntime>>,
  world: Awaited<ReturnType<typeof seedWorld>>,
  clock: ReturnType<typeof freezeRuntimeClock>,
  payments: Array<{
    amountMinor: number;
    currency: string;
    status: "succeeded" | "refunded";
    occurredAt?: Date;
  }>,
) {
  const date = new Date("2026-03-04T10:00:00.000Z");
  const [product] = await runtime.db
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(eq(schema.products.publicId, world.noteA.publicId));
  const userId = uuidv7(clock);
  const learnerId = uuidv7(clock);
  const planId = uuidv7(clock);
  const checkoutId = uuidv7(clock);
  await runtime.db.insert(schema.user).values({
    id: userId,
    email: "buyer@example.com",
    name: "Buyer",
    emailVerified: true,
    createdAt: date,
    updatedAt: date,
  });
  await runtime.db.insert(schema.schoolAccounts).values({
    id: learnerId,
    publicId: createPublicId("sca", clock),
    schoolId: world.schoolA.id,
    userId,
    email: "buyer@example.com",
    displayName: "Buyer",
    status: "active",
    createdAt: date,
    updatedAt: date,
  });
  await runtime.db.insert(schema.storefrontPlans).values({
    id: planId,
    publicId: createPublicId("pln", clock),
    schoolId: world.schoolA.id,
    entityType: "product",
    entityId: world.noteA.publicId,
    name: "Paid",
    description: "",
    includedProducts: [],
    providerProductId: null,
    kind: "one_time",
    amountMinor: 1250,
    billingInterval: null,
    installmentCount: null,
    status: "active",
    isDefault: true,
    createdBy: world.owner.id,
    createdAt: date,
    updatedAt: date,
  });
  await runtime.db.insert(schema.storefrontCheckoutAttempts).values({
    id: checkoutId,
    publicId: createPublicId("chk", clock),
    schoolId: world.schoolA.id,
    schoolAccountId: learnerId,
    productId: product!.id,
    planId,
    provider: "stripe",
    idempotencyKey: "overview-fixture",
    providerCheckoutId: "checkout_overview",
    providerCheckoutUrl: null,
    status: "paid",
    currency: "USD",
    amountMinor: 1250,
    createdAt: date,
    updatedAt: date,
    completedAt: date,
  });
  for (const [index, payment] of payments.entries()) {
    await runtime.db.insert(schema.storefrontPayments).values({
      id: uuidv7(clock),
      publicId: createPublicId("pay", clock),
      checkoutId,
      providerPaymentId: `payment_overview_${index}`,
      kind: "one_time",
      status: payment.status,
      currency: payment.currency,
      amountMinor: payment.amountMinor,
      occurredAt: payment.occurredAt ?? date,
      createdAt: date,
      updatedAt: date,
    });
  }
}
