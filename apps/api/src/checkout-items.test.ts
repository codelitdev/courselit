import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq, sql } from "drizzle-orm";
import { productSales, splitAmountByItems } from "./checkout-items.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld, type SeededWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const RETURN_URL = "http://localhost:3000/checkout/complete";

function item(amountMinor: number, discountAmountMinor = 0) {
  return { amountMinor, discountAmountMinor };
}

describe("splitAmountByItems", () => {
  it("gives a single item the whole amount", () => {
    expect(
      splitAmountByItems(2500, [item(999)]).map((part) => part.amountMinor),
    ).toEqual([2500]);
  });

  it("splits by each item's cost after its discount", () => {
    expect(
      splitAmountByItems(3600, [item(3000, 500), item(1000)]).map(
        (part) => part.amountMinor,
      ),
    ).toEqual([2571, 1029]);
  });

  it("always adds up to the amount", () => {
    for (const amount of [1, 2, 3, 99, 100, 1001, 99999]) {
      const parts = splitAmountByItems(amount, [item(333), item(333), item(334)]);
      expect(parts.reduce((sum, part) => sum + part.amountMinor, 0)).toBe(amount);
    }
  });

  it("splits evenly when nothing costs anything", () => {
    expect(
      splitAmountByItems(3, [item(0), item(0)]).map((part) => part.amountMinor),
    ).toEqual([2, 1]);
  });

  it("returns nothing without items", () => {
    expect(splitAmountByItems(500, [])).toEqual([]);
  });
});

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  return { clock, provider, runtime, world, adminHeaders };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

async function paidProduct(setup: Setup, title: string, amountMinor: number) {
  const product = await dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: setup.adminHeaders,
    body: { kind: "course", title, description: "" },
  });
  expect(product.status).toBe(201);
  const productId = (product.body as { id: string }).id;
  await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: setup.adminHeaders,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  await ensureLiveLesson(setup.runtime, productId);
  const published = await dispatch(setup.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: setup.adminHeaders,
    body: { status: "published" },
  });
  expect(published.status).toBe(200);
  const plan = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: setup.adminHeaders,
    body: {
      name: "Lifetime",
      kind: "one_time",
      amountMinor,
      providerProductId: `pdt_${title}`,
    },
  });
  expect(plan.status).toBe(201);
  const [row] = await setup.runtime.db
    .select()
    .from(schema.products)
    .where(eq(schema.products.publicId, productId));
  const [planRow] = await setup.runtime.db
    .select()
    .from(schema.storefrontPlans)
    .where(eq(schema.storefrontPlans.publicId, (plan.body as { id: string }).id));
  return { product: row!, plan: planRow! };
}

async function signUp(runtime: Runtime, world: SeededWorld, email: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: {},
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: email.split("@")[0],
    },
  });
  expect(response.status).toBe(201);
  return {
    cookie: (response.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!,
    "x-school-id": world.schoolA.publicId,
  };
}

async function enabledCommunity(setup: Setup) {
  const [community] = await setup.runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, setup.world.schoolA.id));
  await setup.runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  return community!;
}

/** A paid checkout written straight to the database, with its items. */
async function paidCheckout(
  setup: Setup,
  input: {
    kind: "storefront" | "community";
    main: {
      productId?: string;
      communityId?: string;
      planId: string;
      amountMinor: number;
    };
    addOn?: { productId: string; planId: string; amountMinor: number };
    paymentMinor: number;
    refundedMinor?: number;
    currency?: string;
  },
) {
  const { runtime, clock, world } = setup;
  const now = clock.now();
  const currency = input.currency ?? "USD";
  const checkoutId = uuidv7(clock);
  const attempt = {
    id: checkoutId,
    publicId: createPublicId("chk", clock),
    schoolId: world.schoolA.id,
    schoolAccountId: null,
    planId: input.main.planId,
    provider: "stripe" as const,
    idempotencyKey: `fixture-${checkoutId}`,
    providerCheckoutId: null,
    providerCheckoutUrl: null,
    status: "paid" as const,
    currency,
    amountMinor: input.paymentMinor,
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  };
  if (input.kind === "storefront") {
    await runtime.db
      .insert(schema.storefrontCheckoutAttempts)
      .values({ ...attempt, productId: input.main.productId! });
  } else {
    await runtime.db
      .insert(schema.communityCheckoutAttempts)
      .values({ ...attempt, communityId: input.main.communityId! });
  }
  const checkoutColumn =
    input.kind === "storefront"
      ? { storefrontCheckoutId: checkoutId }
      : { communityCheckoutId: checkoutId };
  await runtime.db.insert(schema.checkoutItems).values({
    id: uuidv7(clock),
    publicId: createPublicId("cki", clock),
    schoolId: world.schoolA.id,
    ...checkoutColumn,
    role: "main",
    entityType: input.kind === "storefront" ? "product" : "community",
    productId: input.main.productId ?? null,
    communityId: input.main.communityId ?? null,
    planId: input.main.planId,
    currency,
    listAmountMinor: input.main.amountMinor,
    amountMinor: input.main.amountMinor,
    createdAt: now,
  });
  if (input.addOn) {
    await runtime.db.insert(schema.checkoutItems).values({
      id: uuidv7(clock),
      publicId: createPublicId("cki", clock),
      schoolId: world.schoolA.id,
      ...checkoutColumn,
      role: "add_on",
      entityType: "product",
      productId: input.addOn.productId,
      planId: input.addOn.planId,
      currency,
      listAmountMinor: input.addOn.amountMinor,
      amountMinor: input.addOn.amountMinor,
      createdAt: now,
    });
  }
  const payment = {
    id: uuidv7(clock),
    publicId: createPublicId("pay", clock),
    checkoutId,
    providerPaymentId: `pay_${checkoutId}`,
    kind: "one_time" as const,
    status: "succeeded" as const,
    currency,
    amountMinor: input.paymentMinor,
    refundedAmountMinor: input.refundedMinor ?? 0,
    occurredAt: now,
    createdAt: now,
    updatedAt: now,
  };
  if (input.kind === "storefront") {
    await runtime.db.insert(schema.storefrontPayments).values(payment);
  } else {
    await runtime.db.insert(schema.communityPayments).values(payment);
  }
  return checkoutId;
}

describe.serial("checkout items", () => {
  it("records the main item of every new product and community checkout", async () => {
    const setup = await setUp();
    const { product, plan } = await paidProduct(setup, "Course", 2500);
    const coupon = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/coupons",
      headers: setup.adminHeaders,
      body: { code: "TENOFF", discountType: "fixed", amountOffMinor: 1000 },
    });
    expect(coupon.status).toBe(201);
    const learner = await signUp(setup.runtime, setup.world, "buyer@example.com");
    const started = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/learner/checkout",
      headers: { ...learner, "idempotency-key": "product-checkout" },
      body: { planId: plan.publicId, returnUrl: RETURN_URL, couponCode: "TENOFF" },
    });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ amountMinor: 1500 });
    const [attempt] = await setup.runtime.db
      .select()
      .from(schema.storefrontCheckoutAttempts)
      .where(eq(schema.storefrontCheckoutAttempts.productId, product.id));
    const productItems = await setup.runtime.db
      .select()
      .from(schema.checkoutItems)
      .where(eq(schema.checkoutItems.storefrontCheckoutId, attempt!.id));
    expect(productItems).toEqual([
      expect.objectContaining({
        schoolId: setup.world.schoolA.id,
        communityCheckoutId: null,
        role: "main",
        entityType: "product",
        productId: product.id,
        communityId: null,
        planId: plan.id,
        membershipId: null,
        currency: "USD",
        listAmountMinor: 2500,
        amountMinor: 2500,
        discountAmountMinor: 1000,
      }),
    ]);

    const community = await enabledCommunity(setup);
    const communityPlan = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${community.publicId}/plans`,
      headers: setup.adminHeaders,
      body: {
        name: "Members",
        kind: "one_time",
        type: "onetime",
        amountMinor: 4000,
        providerProductId: "community-once",
      },
    });
    expect(communityPlan.status).toBe(201);
    const joined = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community.publicId}/checkout`,
      headers: { ...learner, "idempotency-key": "community-checkout" },
      body: {
        planId: (communityPlan.body as { id: string }).id,
        returnUrl: RETURN_URL,
      },
    });
    expect(joined.status).toBe(201);
    const [communityAttempt] = await setup.runtime.db
      .select()
      .from(schema.communityCheckoutAttempts)
      .where(eq(schema.communityCheckoutAttempts.communityId, community.id));
    const communityItems = await setup.runtime.db
      .select()
      .from(schema.checkoutItems)
      .where(eq(schema.checkoutItems.communityCheckoutId, communityAttempt!.id));
    expect(communityItems).toEqual([
      expect.objectContaining({
        storefrontCheckoutId: null,
        role: "main",
        entityType: "community",
        productId: null,
        communityId: community.id,
        planId: communityAttempt!.planId,
        listAmountMinor: 4000,
        amountMinor: 4000,
        discountAmountMinor: 0,
      }),
    ]);
    await setup.runtime.close();
  });

  it("splits each payment across its items in product sales", async () => {
    const setup = await setUp();
    const course = await paidProduct(setup, "Course", 3000);
    const workbook = await paidProduct(setup, "Workbook", 1000);
    const community = await enabledCommunity(setup);
    // Course with the workbook added: $40 paid, $4 refunded later.
    await paidCheckout(setup, {
      kind: "storefront",
      main: { productId: course.product.id, planId: course.plan.id, amountMinor: 3000 },
      addOn: {
        productId: workbook.product.id,
        planId: workbook.plan.id,
        amountMinor: 1000,
      },
      paymentMinor: 4000,
      refundedMinor: 400,
    });
    // The workbook on its own.
    await paidCheckout(setup, {
      kind: "storefront",
      main: {
        productId: workbook.product.id,
        planId: workbook.plan.id,
        amountMinor: 1000,
      },
      paymentMinor: 1000,
    });
    // A community join with the workbook added at a special price.
    await paidCheckout(setup, {
      kind: "community",
      main: { communityId: community.id, planId: workbook.plan.id, amountMinor: 1500 },
      addOn: {
        productId: workbook.product.id,
        planId: workbook.plan.id,
        amountMinor: 500,
      },
      paymentMinor: 2000,
    });
    // Money in another currency doesn't add up with the school's.
    await paidCheckout(setup, {
      kind: "storefront",
      main: { productId: course.product.id, planId: course.plan.id, amountMinor: 3000 },
      paymentMinor: 3000,
      currency: "EUR",
    });

    const sales = await productSales(setup.runtime.db, {
      schoolId: setup.world.schoolA.id,
      productIds: [course.product.id, workbook.product.id],
      currency: "usd",
    });
    const total = (productId: string) =>
      sales
        .filter((sale) => sale.productId === productId)
        .reduce((sum, sale) => sum + sale.amountMinor, 0);
    expect(total(course.product.id)).toBe(2700);
    expect(total(workbook.product.id)).toBe(900 + 1000 + 500);

    const listed = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/products",
      headers: setup.adminHeaders,
    });
    expect(listed.status).toBe(200);
    const byTitle = new Map(
      (
        listed.body as { items: Array<{ title: string; salesAmountMinor: number }> }
      ).items.map((row) => [row.title, row.salesAmountMinor]),
    );
    expect(byTitle.get("Course")).toBe(2700);
    expect(byTitle.get("Workbook")).toBe(2400);
    await setup.runtime.close();
  });

  it("backfills a main item for checkouts made before items existed", async () => {
    const setup = await setUp();
    const { product, plan } = await paidProduct(setup, "Course", 2500);
    const community = await enabledCommunity(setup);
    const productCheckout = await paidCheckout(setup, {
      kind: "storefront",
      main: { productId: product.id, planId: plan.id, amountMinor: 2500 },
      paymentMinor: 2500,
    });
    const communityCheckout = await paidCheckout(setup, {
      kind: "community",
      main: { communityId: community.id, planId: plan.id, amountMinor: 4000 },
      paymentMinor: 4000,
    });
    await setup.runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({
        couponCode: "TENOFF",
        subtotalAmountMinor: 3500,
        discountAmountMinor: 1000,
      })
      .where(eq(schema.storefrontCheckoutAttempts.id, productCheckout));
    await setup.runtime.db.delete(schema.checkoutItems);

    const migration = readFileSync(
      path.join(import.meta.dir, "../drizzle/0003_checkout_items.sql"),
      "utf8",
    );
    const backfill = migration
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.includes('INSERT INTO "checkout_items"'));
    expect(backfill).toHaveLength(2);
    for (let run = 0; run < 2; run += 1) {
      for (const statement of backfill) {
        await setup.runtime.db.execute(sql.raw(statement));
      }
    }

    const items = await setup.runtime.db.select().from(schema.checkoutItems);
    expect(items).toHaveLength(2);
    expect(
      items.find((row) => row.storefrontCheckoutId === productCheckout),
    ).toMatchObject({
      id: productCheckout,
      publicId: `cki_${productCheckout.replaceAll("-", "")}`,
      role: "main",
      entityType: "product",
      productId: product.id,
      planId: plan.id,
      listAmountMinor: 3500,
      amountMinor: 3500,
      discountAmountMinor: 1000,
    });
    expect(
      items.find((row) => row.communityCheckoutId === communityCheckout),
    ).toMatchObject({
      role: "main",
      entityType: "community",
      communityId: community.id,
      listAmountMinor: 4000,
      amountMinor: 4000,
      discountAmountMinor: 0,
    });
    await setup.runtime.close();
  });
});
