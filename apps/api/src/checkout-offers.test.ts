import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  const world = await seedWorld(runtime, clock);
  const admin = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  return { clock, runtime, world, admin };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

async function product(
  setup: Setup,
  title: string,
  plan: Record<string, unknown> | null,
  headers: Record<string, string> = setup.admin,
) {
  const created = await dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/products",
    headers,
    body: { kind: "course", title, description: "" },
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  const free = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  expect(free.status).toBe(201);
  await ensureLiveLesson(setup.runtime, productId);
  const published = await dispatch(setup.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers,
    body: { status: "published" },
  });
  expect(published.status).toBe(200);
  if (!plan) return { productId, planId: (free.body as { id: string }).id };
  const paid = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers,
    body: plan,
  });
  expect(paid.status).toBe(201);
  return { productId, planId: (paid.body as { id: string }).id };
}

const oneTime = (amountMinor: number) => ({
  name: "Lifetime",
  kind: "one_time",
  amountMinor,
  providerProductId: `pdt_${amountMinor}`,
});

function setBump(
  setup: Setup,
  planId: string,
  body: Record<string, unknown>,
  path = `/v1/plans/${planId}/order-bump`,
) {
  return dispatch(setup.runtime, {
    method: "PUT",
    path,
    headers: setup.admin,
    body,
  });
}

async function planList(setup: Setup, path: string) {
  const listed = await dispatch(setup.runtime, {
    method: "GET",
    path,
    headers: setup.admin,
  });
  expect(listed.status).toBe(200);
  return (listed.body as { items: Array<{ id: string; orderBump: unknown }> }).items;
}

describe.serial("checkout offers", () => {
  it("sets, replaces, lists and removes a product plan's order bump", async () => {
    const setup = await setUp();
    const course = await product(setup, "Course", oneTime(5000));
    const workbook = await product(setup, "Workbook", oneTime(2500));
    const templates = await product(setup, "Templates", oneTime(1500));

    const set = await setBump(setup, course.planId, {
      addOnProductId: workbook.productId,
      specialAmountMinor: 1900,
      headline: "  Add the workbook  ",
      description: "Every exercise, printable.",
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      id: expect.stringMatching(/^cof_/),
      addOnProductId: workbook.productId,
      addOnProductTitle: "Workbook",
      addOnPlanId: workbook.planId,
      listAmountMinor: 2500,
      specialAmountMinor: 1900,
      amountMinor: 1900,
      headline: "Add the workbook",
      description: "Every exercise, printable.",
      enabled: true,
      available: true,
      unavailableReason: null,
    });

    const replaced = await setBump(setup, course.planId, {
      addOnProductId: templates.productId,
      headline: "",
      enabled: false,
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({
      id: (set.body as { id: string }).id,
      addOnProductId: templates.productId,
      specialAmountMinor: null,
      amountMinor: 1500,
      headline: null,
      description: null,
      enabled: false,
      available: true,
    });
    expect(await setup.runtime.db.select().from(schema.checkoutOffers)).toHaveLength(1);

    const plans = await planList(setup, `/v1/products/${course.productId}/plans`);
    expect(plans.find((plan) => plan.id === course.planId)?.orderBump).toMatchObject({
      addOnProductId: templates.productId,
      enabled: false,
    });
    expect(plans.filter((plan) => plan.orderBump !== null)).toHaveLength(1);

    const removed = await dispatch(setup.runtime, {
      method: "DELETE",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: setup.admin,
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: (set.body as { id: string }).id });
    const again = await dispatch(setup.runtime, {
      method: "DELETE",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: setup.admin,
    });
    expect(again.status).toBe(404);

    const audit = await setup.runtime.db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.resourceType, "checkout_offer"));
    expect(audit.map((row) => row.action)).toEqual([
      "checkout_offer.set",
      "checkout_offer.set",
      "checkout_offer.removed",
    ]);
    await setup.runtime.close();
  });

  it("refuses offers that can't be sold", async () => {
    const setup = await setUp();
    const course = await product(setup, "Course", oneTime(5000));
    const workbook = await product(setup, "Workbook", oneTime(2500));
    const freebie = await product(setup, "Freebie", null);
    const subscription = await product(setup, "Club", {
      name: "Monthly",
      kind: "subscription",
      amountMinor: 1000,
      billingInterval: "month",
      providerProductId: "pdt_club",
    });
    const reason = (response: { body: unknown }) =>
      (response.body as { details?: { reason?: string } }).details?.reason;

    const sameProduct = await setBump(setup, course.planId, {
      addOnProductId: course.productId,
    });
    expect(sameProduct.status).toBe(400);
    expect(reason(sameProduct)).toBe("order_bump_same_product");

    const notOneTime = await setBump(setup, subscription.planId, {
      addOnProductId: workbook.productId,
    });
    expect(notOneTime.status).toBe(400);
    expect(reason(notOneTime)).toBe("order_bump_plan_not_one_time");

    const freePlan = await setBump(setup, freebie.planId, {
      addOnProductId: workbook.productId,
    });
    expect(reason(freePlan)).toBe("order_bump_plan_not_one_time");

    const noPaidPlan = await setBump(setup, course.planId, {
      addOnProductId: freebie.productId,
    });
    expect(noPaidPlan.status).toBe(400);
    expect(reason(noPaidPlan)).toBe("order_bump_add_on_unavailable");

    const tooDear = await setBump(setup, course.planId, {
      addOnProductId: workbook.productId,
      specialAmountMinor: 2600,
    });
    expect(tooDear.status).toBe(400);
    expect(reason(tooDear)).toBe("order_bump_special_price_too_high");

    const longHeadline = await setBump(setup, course.planId, {
      addOnProductId: workbook.productId,
      headline: "x".repeat(81),
    });
    expect(longHeadline.status).toBe(400);

    const missing = await setBump(setup, course.planId, { addOnProductId: "nope" });
    expect(reason(missing)).toBe("order_bump_add_on_not_found");

    expect(await setup.runtime.db.select().from(schema.checkoutOffers)).toHaveLength(0);
    await setup.runtime.close();
  });

  it("keeps offers inside their school", async () => {
    const setup = await setUp();
    const course = await product(setup, "Course", oneTime(5000));
    const otherSchool = {
      cookie: setup.world.owner.sessionCookie,
      "x-school-id": setup.world.schoolB.publicId,
    };
    const foreign = await product(setup, "Foreign", oneTime(900), otherSchool);

    const crossSchoolAddOn = await setBump(setup, course.planId, {
      addOnProductId: foreign.productId,
    });
    expect(crossSchoolAddOn.status).toBe(400);
    expect(
      (crossSchoolAddOn.body as { details?: { reason?: string } }).details?.reason,
    ).toBe("order_bump_add_on_not_found");

    const crossSchoolPlan = await dispatch(setup.runtime, {
      method: "PUT",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: otherSchool,
      body: { addOnProductId: foreign.productId },
    });
    expect(crossSchoolPlan.status).toBe(404);

    const outsider = await dispatch(setup.runtime, {
      method: "PUT",
      path: `/v1/plans/${course.planId}/order-bump`,
      headers: {
        cookie: setup.world.outsider.sessionCookie,
        "x-school-id": setup.world.schoolA.publicId,
      },
      body: { addOnProductId: course.productId },
    });
    expect(outsider.status).toBe(403);
    expect(await setup.runtime.db.select().from(schema.checkoutOffers)).toHaveLength(0);
    await setup.runtime.close();
  });

  it("reports offers that can no longer be shown", async () => {
    const setup = await setUp();
    const course = await product(setup, "Course", oneTime(5000));
    const workbook = await product(setup, "Workbook", oneTime(2500));
    expect(
      (await setBump(setup, course.planId, { addOnProductId: workbook.productId }))
        .status,
    ).toBe(200);

    await dispatch(setup.runtime, {
      method: "PATCH",
      path: `/v1/products/${workbook.productId}`,
      headers: setup.admin,
      body: { status: "draft" },
    });
    const plans = await planList(setup, `/v1/products/${course.productId}/plans`);
    expect(plans.find((plan) => plan.id === course.planId)?.orderBump).toMatchObject({
      available: false,
      unavailableReason: "add_on_unavailable",
      addOnPlanId: null,
      amountMinor: null,
    });
    await setup.runtime.close();
  });

  it("offers add-ons on community plans only while members join automatically", async () => {
    const setup = await setUp();
    const workbook = await product(setup, "Workbook", oneTime(2500));
    const [community] = await setup.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, setup.world.schoolA.id));
    await setup.runtime.db
      .update(schema.communities)
      .set({ enabled: true, autoAcceptMembers: true })
      .where(eq(schema.communities.id, community!.id));
    const plan = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: setup.admin,
      body: {
        name: "Members",
        kind: "one_time",
        type: "onetime",
        amountMinor: 4000,
        providerProductId: "community-once",
      },
    });
    expect(plan.status).toBe(201);
    const planId = (plan.body as { id: string }).id;
    const path = `/v1/community-plans/${planId}/order-bump`;

    const productPath = await setBump(
      setup,
      planId,
      { addOnProductId: workbook.productId },
      `/v1/plans/${planId}/order-bump`,
    );
    expect(productPath.status).toBe(404);

    const set = await setBump(
      setup,
      planId,
      { addOnProductId: workbook.productId },
      path,
    );
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ available: true, amountMinor: 2500 });

    await setup.runtime.db
      .update(schema.communities)
      .set({ autoAcceptMembers: false })
      .where(
        and(
          eq(schema.communities.id, community!.id),
          eq(schema.communities.schoolId, setup.world.schoolA.id),
        ),
      );
    const plans = await planList(setup, `/v1/communities/${community!.publicId}/plans`);
    expect(plans.find((row) => row.id === planId)?.orderBump).toMatchObject({
      available: false,
      unavailableReason: "community_requires_approval",
    });
    const refused = await setBump(
      setup,
      planId,
      { addOnProductId: workbook.productId },
      path,
    );
    expect(refused.status).toBe(400);
    expect((refused.body as { details?: { reason?: string } }).details?.reason).toBe(
      "order_bump_community_requires_approval",
    );

    const removed = await dispatch(setup.runtime, {
      method: "DELETE",
      path,
      headers: setup.admin,
    });
    expect(removed.status).toBe(200);
    await setup.runtime.close();
  });
});
