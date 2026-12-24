import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

describe.serial("product analytics", () => {
  it("counts a certificate holder as finished, unless it was revoked", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const [product] = await runtime.db
        .select()
        .from(schema.products)
        .where(eq(schema.products.publicId, world.noteA.publicId));
      const userId = `learner_${uuidv7(clock)}`;
      await runtime.db.insert(schema.user).values({
        id: userId,
        name: "Finisher",
        email: "finisher@example.com",
        emailVerified: true,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      const accountId = uuidv7(clock);
      await runtime.db.insert(schema.schoolAccounts).values({
        id: accountId,
        publicId: createPublicId("sca", clock),
        schoolId: world.schoolA.id,
        userId,
        email: "finisher@example.com",
        displayName: "Finisher",
        status: "active",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      await runtime.db.insert(schema.certificates).values({
        id: uuidv7(clock),
        publicId: createPublicId("crt", clock),
        verificationId: "verify-finisher",
        schoolId: world.schoolA.id,
        productId: product!.id,
        schoolAccountId: accountId,
        issuedAt: new Date("2026-03-04T10:00:00.000Z"),
      });
      const completions = async () => {
        const response = await dispatch(runtime, {
          method: "GET",
          path: `/v1/products/${world.noteA.publicId}/analytics?range=7d`,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
        });
        return (response.body as { completions: { count: number } }).completions.count;
      };
      expect(await completions()).toBe(1);

      await runtime.db.update(schema.certificates).set({ revokedAt: clock.now() });
      expect(await completions()).toBe(0);
    } finally {
      await runtime.close();
    }
  });

  it("returns the school-scoped dashboard read model with a complete date series", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=7d`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      productId: world.noteA.publicId,
      range: "7d",
      currency: "USD",
      sales: {
        amountMinor: 0,
        growth: 0,
      },
      customers: { count: 0, growth: 0 },
      completions: { count: 0, growth: 0 },
      downloads: { count: 0, growth: 0 },
    });
    const body = response.body as {
      sales: { points: Array<{ date: string; amountMinor: number }> };
    };
    expect(body.sales.points).toHaveLength(7);
    expect(body.sales.points[0]).toEqual({ date: "2026-02-27", amountMinor: 0 });
    expect(body.sales.points[6]).toEqual({ date: "2026-03-05", amountMinor: 0 });

    const longerRange = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=30d`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(longerRange.status).toBe(200);
    expect(
      (longerRange.body as { sales: { points: unknown[] } }).sales.points,
    ).toHaveLength(30);

    const yearRange = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=1y`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(yearRange.status).toBe(200);
    expect(
      (yearRange.body as { sales: { points: unknown[] } }).sales.points,
    ).toHaveLength(366);

    // Like main: today only, and everything since the school was created.
    const today = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=1d`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(today.status).toBe(200);
    expect((today.body as { sales: { points: unknown[] } }).sales.points).toEqual([
      { date: "2026-03-05", amountMinor: 0 },
    ]);
    const lifetime = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=lifetime`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(lifetime.status).toBe(200);
    // The seeded school was created on the frozen clock's day.
    expect(lifetime.body).toMatchObject({ range: "lifetime", sales: { growth: 0 } });
    expect((lifetime.body as { sales: { points: unknown[] } }).sales.points).toEqual([
      { date: "2026-03-05", amountMinor: 0 },
    ]);

    await runtime.close();
  });

  it("keeps analytics tenant-scoped and validates the requested range", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const wrongSchool = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolB.publicId,
      },
    });
    expect(wrongSchool.status).toBe(404);

    const invalidRange = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/analytics?range=2d`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(invalidRange.status).toBe(400);

    await runtime.close();
  });

  it("aggregates payments, customers, and completed course progress", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const now = clock.now();
    const eventDate = new Date("2026-03-04T10:00:00.000Z");
    const product = (
      await runtime.db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(eq(schema.products.publicId, world.noteA.publicId))
        .limit(1)
    )[0]!;
    const learnerId = uuidv7(clock);
    const sectionId = uuidv7(clock);
    const lessonId = uuidv7(clock);
    const membershipId = uuidv7(clock);
    const planId = uuidv7(clock);
    const checkoutId = uuidv7(clock);

    const userId = uuidv7(clock);
    await runtime.db.insert(schema.user).values({
      id: userId,
      email: "learner@example.com",
      name: "Learner",
      emailVerified: true,
      createdAt: eventDate,
      updatedAt: eventDate,
    });
    await runtime.db.insert(schema.schoolAccounts).values({
      id: learnerId,
      publicId: createPublicId("sca", clock),
      schoolId: world.schoolA.id,
      userId,
      email: "learner@example.com",
      displayName: "Learner",
      status: "active",
      createdAt: eventDate,
      updatedAt: eventDate,
    });
    await runtime.db.insert(schema.productSections).values({
      id: sectionId,
      publicId: createPublicId("sec", clock),
      schoolId: world.schoolA.id,
      productId: product.id,
      title: "First section",
      position: 1,
      createdBy: world.owner.id,
      createdAt: now,
      updatedAt: now,
    });
    await runtime.db.insert(schema.lessons).values({
      id: lessonId,
      publicId: createPublicId("les", clock),
      schoolId: world.schoolA.id,
      productId: product.id,
      sectionId,
      title: "First lesson",
      type: "page",
      content: { type: "doc", content: [] },
      requiresEnrollment: true,
      status: "published",
      position: 1,
      createdAt: now,
      updatedAt: now,
    });
    // A draft lesson the learner can't see doesn't keep the course unfinished,
    // just as it doesn't hold back the certificate.
    await runtime.db.insert(schema.lessons).values({
      id: uuidv7(clock),
      publicId: createPublicId("les", clock),
      schoolId: world.schoolA.id,
      productId: product.id,
      sectionId,
      title: "Unfinished draft",
      type: "page",
      content: { type: "doc", content: [] },
      requiresEnrollment: true,
      status: "draft",
      position: 2,
      createdAt: now,
      updatedAt: now,
    });
    // A free enrolment and an abandoned paid checkout (still pending): only
    // the free one is a second customer.
    for (const [email, status] of [
      ["free@example.com", "active"],
      ["abandoned@example.com", "pending"],
    ] as const) {
      const otherUserId = uuidv7(clock);
      const otherAccountId = uuidv7(clock);
      await runtime.db.insert(schema.user).values({
        id: otherUserId,
        email,
        name: email,
        emailVerified: true,
        createdAt: eventDate,
        updatedAt: eventDate,
      });
      await runtime.db.insert(schema.schoolAccounts).values({
        id: otherAccountId,
        publicId: createPublicId("sca", clock),
        schoolId: world.schoolA.id,
        userId: otherUserId,
        email,
        displayName: email,
        status: "active",
        createdAt: eventDate,
        updatedAt: eventDate,
      });
      await runtime.db.insert(schema.learnerMemberships).values({
        id: uuidv7(clock),
        publicId: createPublicId("lrm", clock),
        schoolId: world.schoolA.id,
        schoolAccountId: otherAccountId,
        entityType: "product",
        entityId: world.noteA.publicId,
        status,
        createdAt: eventDate,
        updatedAt: eventDate,
      });
    }
    await runtime.db.insert(schema.learnerMemberships).values({
      id: membershipId,
      publicId: createPublicId("lrm", clock),
      schoolId: world.schoolA.id,
      schoolAccountId: learnerId,
      entityType: "product",
      entityId: world.noteA.publicId,
      paymentPlanId: null,
      status: "active",
      role: null,
      subscriptionId: null,
      subscriptionMethod: null,
      joiningReason: "",
      rejectionReason: null,
      sessionId: null,
      isIncludedInPlan: false,
      parentMembershipId: null,
      createdAt: eventDate,
      updatedAt: eventDate,
    });
    await runtime.db.insert(schema.lessonProgress).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      membershipId,
      lessonId,
      startedAt: eventDate,
      completedAt: eventDate,
      createdAt: eventDate,
    });
    await runtime.db.insert(schema.storefrontPlans).values({
      id: planId,
      publicId: createPublicId("pln", clock),
      schoolId: world.schoolA.id,
      entityType: "product",
      entityId: world.noteA.publicId,
      name: "Paid access",
      description: "",
      includedProducts: [],
      providerProductId: "pdt_test",
      kind: "one_time",
      amountMinor: 1250,
      billingInterval: null,
      installmentCount: null,
      status: "active",
      isDefault: true,
      createdBy: world.owner.id,
      createdAt: now,
      updatedAt: now,
    });
    await runtime.db.insert(schema.storefrontCheckoutAttempts).values({
      id: checkoutId,
      publicId: createPublicId("chk", clock),
      schoolId: world.schoolA.id,
      schoolAccountId: learnerId,
      productId: product.id,
      planId,
      provider: "stripe",
      idempotencyKey: "analytics-fixture",
      providerCheckoutId: "checkout_analytics",
      providerCheckoutUrl: null,
      status: "paid",
      currency: "INR",
      amountMinor: 1250,
      createdAt: eventDate,
      updatedAt: eventDate,
      completedAt: eventDate,
    });
    await runtime.db.insert(schema.checkoutItems).values({
      id: uuidv7(clock),
      publicId: createPublicId("cki", clock),
      schoolId: world.schoolA.id,
      storefrontCheckoutId: checkoutId,
      role: "main",
      entityType: "product",
      productId: product.id,
      planId,
      currency: "INR",
      listAmountMinor: 1250,
      amountMinor: 1250,
      createdAt: eventDate,
    });
    await runtime.db.insert(schema.storefrontPayments).values({
      id: uuidv7(clock),
      publicId: createPublicId("pay", clock),
      checkoutId,
      providerPaymentId: "payment_analytics",
      kind: "one_time",
      status: "succeeded",
      currency: "INR",
      amountMinor: 1250,
      // A partial refund lowers sales by what went back.
      refundedAmountMinor: 250,
      occurredAt: eventDate,
      createdAt: eventDate,
      updatedAt: eventDate,
    });
    // Money in another currency (from before a currency change) and a refund
    // don't add to the INR sales figure.
    for (const [suffix, currency, status] of [
      ["usd", "USD", "succeeded"],
      ["refunded", "INR", "refunded"],
    ] as const) {
      await runtime.db.insert(schema.storefrontPayments).values({
        id: uuidv7(clock),
        publicId: createPublicId("pay", clock),
        checkoutId,
        providerPaymentId: `payment_analytics_${suffix}`,
        kind: "one_time",
        status,
        currency,
        amountMinor: 9999,
        occurredAt: eventDate,
        createdAt: eventDate,
        updatedAt: eventDate,
      });
    }

    await runtime.db
      .update(schema.schools)
      .set({ currency: "INR" })
      .where(eq(schema.schools.id, world.schoolA.id));
    const response = await dispatch(runtime, {
      method: "GET",
      path: "/v1/products/" + world.noteA.publicId + "/analytics?range=7d",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      currency: "INR",
      // Nothing happened the week before, so there is no percentage change.
      sales: { amountMinor: 1000, growth: null },
      customers: { count: 2, growth: null },
      completions: { count: 1, growth: null },
    });
    expect(
      (
        response.body as {
          sales: { points: Array<{ date: string; amountMinor: number }> };
        }
      ).sales.points.find((point) => point.date === "2026-03-04"),
    ).toEqual({ date: "2026-03-04", amountMinor: 1000 });

    await runtime.close();
  });
});
