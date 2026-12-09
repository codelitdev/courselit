import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

describe.serial("community payment plans", () => {
  it("allows multiple community payment plans of the same kind unlocking different perks", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      // Paid plans need a payment provider.
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };

    const communities = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    const community = communities[0]!;

    // 1. Create first free plan
    const freePlan1 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "Basic Member",
        description: "General discussion access",
        kind: "free",
        type: "free",
        amountMinor: 0,
      },
    });
    expect(freePlan1.status).toBe(201);
    expect((freePlan1.body as { isDefault: boolean }).isDefault).toBe(true);

    // 2. Create second free plan (different perks/description)
    const freePlan2 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "Partner Member",
        description: "Special partner free access",
        kind: "free",
        type: "free",
        amountMinor: 0,
      },
    });
    expect(freePlan2.status).toBe(201);
    expect((freePlan2.body as { isDefault: boolean }).isDefault).toBe(false);

    // 3. Create multiple one-time plans (e.g. standard lifetime vs VIP lifetime)
    const oneTimePlan1 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "Lifetime Access",
        description: "Standard lifetime membership",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 100,
        amountMinor: 10000,
      },
    });
    expect(oneTimePlan1.status).toBe(201);

    const oneTimePlan2 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "VIP Lifetime Access",
        description: "VIP lifetime membership with included courses",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 250,
        amountMinor: 25000,
        includedProducts: [world.noteA.publicId],
      },
    });
    expect(oneTimePlan2.status).toBe(201);

    // 4. Create multiple subscription plans with same billing interval (e.g. $10/mo vs $30/mo tiers)
    const subMonthlyTier1 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "Silver Supporter",
        description: "Access to silver spaces",
        kind: "subscription",
        type: "subscription",
        billingInterval: "month",
        subscriptionMonthlyAmount: 10,
        amountMinor: 1000,
      },
    });
    expect(subMonthlyTier1.status).toBe(201);

    const subMonthlyTier2 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
      body: {
        name: "Gold Supporter",
        description: "Access to all spaces and premium perks",
        kind: "subscription",
        type: "subscription",
        billingInterval: "month",
        subscriptionMonthlyAmount: 30,
        amountMinor: 3000,
        includedProducts: [world.noteA.publicId],
      },
    });
    expect(subMonthlyTier2.status).toBe(201);

    // 5. Update existing plan to same kind without conflict
    const plan2Id = (oneTimePlan2.body as { id: string }).id;
    const updatedPlan2 = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${plan2Id}`,
      headers,
      body: {
        name: "VIP Lifetime Access Plus",
        oneTimeAmount: 300,
        amountMinor: 30000,
      },
    });
    expect(updatedPlan2.status).toBe(200);
    expect((updatedPlan2.body as { name: string }).name).toBe("VIP Lifetime Access Plus");

    // 6. Verify listing returns all active community plans
    const listRes = await dispatch(runtime, {
      method: "GET",
      path: `/v1/communities/${community.publicId}/plans`,
      headers,
    });
    expect(listRes.status).toBe(200);
    const items = (listRes.body as { items: Array<{ name: string; kind: string }> }).items;
    expect(items).toHaveLength(6);

    // 7. Verify product plans still enforce single active plan per kind
    const productPlan1 = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/plans`,
      headers,
      body: {
        name: "Note One Time 1",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 10,
        amountMinor: 1000,
      },
    });
    expect(productPlan1.status).toBe(201);

    const productPlan2Duplicate = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/plans`,
      headers,
      body: {
        name: "Note One Time 2",
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 20,
        amountMinor: 2000,
      },
    });
    expect(productPlan2Duplicate.status).toBe(409);
    expect(productPlan2Duplicate.body).toMatchObject({
      code: "conflict",
      details: { reason: "duplicate_payment_plan" },
    });

    await runtime.close();
  });

  it("lists the published products included with each public community plan", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      // Paid plans need a payment provider.
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));

    const draft = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers,
      body: { title: "Draft bonus", kind: "download" },
    });
    expect(draft.status).toBe(201);
    const draftId = (draft.body as { id: string }).id;
    await runtime.db
      .update(schema.products)
      .set({ status: "published" })
      .where(eq(schema.products.publicId, world.noteA.publicId));

    const plan = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers,
      body: {
        name: "All access",
        type: "onetime",
        oneTimeAmount: 50,
        includedProducts: [world.noteA.publicId, draftId],
      },
    });
    expect(plan.status).toBe(201);

    const publicPlans = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/communities/${community!.publicId}/plans`,
      headers: {},
    });
    expect(publicPlans.status).toBe(200);
    const items = (
      publicPlans.body as {
        items: Array<{
          name: string;
          includedProducts: string[];
          includedProductSummaries: Array<Record<string, unknown>>;
        }>;
      }
    ).items;
    const allAccess = items.find((item) => item.name === "All access");
    expect(allAccess?.includedProducts).toEqual([world.noteA.publicId]);
    expect(allAccess?.includedProductSummaries).toEqual([
      {
        id: world.noteA.publicId,
        kind: "course",
        slug: "seed-product",
        title: "Seed product",
        featuredImage: null,
      },
    ]);
    for (const item of items.filter((candidate) => candidate !== allAccess)) {
      expect(item.includedProductSummaries).toEqual([]);
    }

    await runtime.close();
  });

  it("lists the community spaces each public plan opens and badges only the plan the creator picks", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({
      clock,
      paymentProvider: new MemoryPaymentProvider(),
    });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    const plansPath = `/v1/communities/${community!.publicId}/plans`;
    const createPlan = async (body: Record<string, unknown>) => {
      const response = await dispatch(runtime, {
        method: "POST",
        path: plansPath,
        headers,
        body,
      });
      expect(response.status).toBe(201);
      return response.body as { id: string; isDefault: boolean; recommended: boolean };
    };

    // The first plan is shown first, but nobody asked to recommend it.
    const free = await createPlan({ name: "Free", type: "free" });
    expect(free).toMatchObject({ isDefault: true, recommended: false });
    const monthly = await createPlan({
      name: "Pro monthly",
      type: "subscription",
      subscriptionMonthlyAmount: 10,
    });
    const yearly = await createPlan({
      name: "Pro yearly",
      type: "subscription",
      subscriptionYearlyAmount: 100,
      recommended: true,
    });
    expect(yearly.recommended).toBe(true);

    // The provisioned General space is open to every member.
    const spaces = await dispatch(runtime, {
      method: "GET",
      path: "/v1/spaces",
      headers,
    });
    expect(spaces.status).toBe(200);
    const general = (
      spaces.body as { items: Array<{ id: string; name: string; slug: string }> }
    ).items.find((space) => space.name === "General");
    expect(general).toBeDefined();
    const lounge = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers,
      body: {
        name: "Pro lounge",
        unlocks: [
          {
            entityType: "community",
            entityId: community!.publicId,
            planIds: [monthly.id, yearly.id],
          },
        ],
      },
    });
    expect(lounge.status).toBe(201);
    const loungeId = (lounge.body as { id: string }).id;

    // A course's discussion stays out, even when a community unlock points at it.
    const now = clock.now();
    const [courseSpace] = await runtime.db
      .insert(schema.spaces)
      .values({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        publicId: "spc_course_discussion",
        schoolId: world.schoolA.id,
        name: "Course discussion",
        slug: "course-discussion",
        position: 99,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await runtime.db
      .update(schema.products)
      .set({ discussionSpaceId: courseSpace!.id })
      .where(eq(schema.products.publicId, world.noteA.publicId));
    await runtime.db.insert(schema.spaceUnlocks).values({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      schoolId: world.schoolA.id,
      spaceId: courseSpace!.id,
      entityType: "community",
      entityId: community!.publicId,
      createdAt: now,
    });

    type PublicPlan = {
      id: string;
      recommended: boolean;
      unlockedSpaces: Array<{ id: string; name: string; slug: string }>;
    };
    const listPublic = async () => {
      const response = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/communities/${community!.publicId}/plans`,
        headers: {},
      });
      expect(response.status).toBe(200);
      return (response.body as { items: PublicPlan[] }).items;
    };
    const byId = (items: PublicPlan[], id: string) =>
      items.find((item) => item.id === id)!;

    let items = await listPublic();
    expect(byId(items, free.id).unlockedSpaces).toEqual([
      { id: general!.id, name: "General", slug: general!.slug },
    ]);
    for (const plan of [monthly, yearly]) {
      expect(byId(items, plan.id).unlockedSpaces.map((space) => space.id)).toEqual([
        general!.id,
        loungeId,
      ]);
    }
    expect(items.map((item) => [item.id, item.recommended])).toEqual([
      [free.id, false],
      [monthly.id, false],
      [yearly.id, true],
    ]);

    // Recommending another plan moves the badge; only one plan has it.
    const moved = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${monthly.id}`,
      headers,
      body: { recommended: true },
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ recommended: true });
    items = await listPublic();
    expect(items.filter((item) => item.recommended).map((item) => item.id)).toEqual([
      monthly.id,
    ]);

    const cleared = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${monthly.id}`,
      headers,
      body: { recommended: false },
    });
    expect(cleared.status).toBe(200);
    items = await listPublic();
    expect(items.some((item) => item.recommended)).toBe(false);

    await runtime.close();
  });
});
