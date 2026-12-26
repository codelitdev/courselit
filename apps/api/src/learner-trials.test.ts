import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { PAYMENT_TRIAL_CAPABILITIES } from "@courselit/api-contract";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  type TrialEntity,
  type TrialCheckoutRef,
  isTrialAvailable,
  isTrialing,
  isUnconvertedTrial,
  claimTrialUsageAtStart,
  offeredTrial,
  pendingTrialEventHandling,
  TRIAL_START_WAIT_MS,
  releaseTrialUsage,
  reserveTrialUsage,
  trialEndsAt,
} from "./learner-trials.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

const NOW = new Date("2026-03-05T00:00:00.000Z");

describe("offeredTrial", () => {
  const plan = { kind: "subscription" as const, trialDays: 14, trialRequiresPaymentMethod: true };
  const stripe = PAYMENT_TRIAL_CAPABILITIES.stripe;

  it("offers the plan's trial when the provider can honour it", () => {
    expect(offeredTrial(plan, stripe)).toEqual({ days: 14, requirePaymentMethod: true });
  });

  it("offers nothing for plans without a trial or that aren't subscriptions", () => {
    expect(offeredTrial({ ...plan, trialDays: null }, stripe)).toBeNull();
    expect(offeredTrial({ ...plan, kind: "installment" }, stripe)).toBeNull();
  });

  it("drops the trial when the community requires approval", () => {
    expect(offeredTrial(plan, stripe, { requiresApproval: true })).toBeNull();
  });

  it("drops the trial with a discount code the provider can't combine", () => {
    expect(offeredTrial(plan, stripe, { hasDiscount: true })).toBeNull();
    expect(
      offeredTrial(plan, { ...stripe, trialDiscounts: true }, { hasDiscount: true }),
    ).toEqual({ days: 14, requirePaymentMethod: true });
  });

  it("drops a trial the provider can't honour", () => {
    expect(
      offeredTrial({ ...plan, trialRequiresPaymentMethod: false }, PAYMENT_TRIAL_CAPABILITIES.razorpay),
    ).toBeNull();
    expect(offeredTrial({ ...plan, trialDays: 120 }, stripe)).toBeNull();
    expect(offeredTrial(plan, { supported: false, reason: "no_payment_provider" })).toBeNull();
  });
});

describe("trial state", () => {
  it("ends a trial `days` days after it starts", () => {
    expect(trialEndsAt(7, NOW)).toEqual(new Date("2026-03-12T00:00:00.000Z"));
  });

  it("derives trialing from the end date and conversion", () => {
    const future = new Date("2026-03-12T00:00:00.000Z");
    const past = new Date("2026-03-01T00:00:00.000Z");
    expect(isTrialing({ trialEndsAt: future, trialConvertedAt: null }, NOW)).toBe(true);
    expect(isTrialing({ trialEndsAt: past, trialConvertedAt: null }, NOW)).toBe(false);
    expect(isTrialing({ trialEndsAt: future, trialConvertedAt: NOW }, NOW)).toBe(false);
    expect(isTrialing({ trialEndsAt: null, trialConvertedAt: null }, NOW)).toBe(false);
    expect(isUnconvertedTrial({ trialEndsAt: past, trialConvertedAt: null })).toBe(
      true,
    );
    expect(isUnconvertedTrial({ trialEndsAt: past, trialConvertedAt: NOW })).toBe(
      false,
    );
    expect(isUnconvertedTrial({ trialEndsAt: null, trialConvertedAt: null })).toBe(
      false,
    );
  });
});

describe("pendingTrialEventHandling", () => {
  const pending = { trialDays: 7, status: "pending", createdAt: NOW };
  const soon = new Date(NOW.getTime() + 60_000);
  const late = new Date(NOW.getTime() + TRIAL_START_WAIT_MS);

  it("waits for the trial start, for at most a day", () => {
    for (const event of [
      "subscription.active",
      "payment.failed",
      "payment.succeeded",
    ]) {
      expect(pendingTrialEventHandling(pending, event, 0, soon)).toBe("wait");
      expect(pendingTrialEventHandling(pending, event, 0, late)).toBe("apply");
    }
    expect(pendingTrialEventHandling(pending, "payment.succeeded", null, soon)).toBe(
      "wait",
    );
  });

  it("drops the trial at once when the provider charged instead", () => {
    expect(pendingTrialEventHandling(pending, "payment.succeeded", 2500, soon)).toBe(
      "charged",
    );
    expect(pendingTrialEventHandling(pending, "payment.succeeded", 2500, late)).toBe(
      "charged",
    );
  });

  it("lets no-op events, normal checkouts and started trials through", () => {
    expect(pendingTrialEventHandling(pending, "payment.ignored", null, soon)).toBe(
      "apply",
    );
    expect(pendingTrialEventHandling(pending, "payment.processing", null, soon)).toBe(
      "apply",
    );
    expect(pendingTrialEventHandling(pending, "checkout.expired", null, soon)).toBe(
      "apply",
    );
    expect(
      pendingTrialEventHandling(
        { ...pending, trialDays: null },
        "subscription.active",
        null,
        soon,
      ),
    ).toBe("apply");
    expect(
      pendingTrialEventHandling(
        { ...pending, status: "trial_started" },
        "payment.succeeded",
        2500,
        soon,
      ),
    ).toBe("apply");
  });
});

describe.serial("trial usage", () => {
  let runtime: Awaited<ReturnType<typeof createPgliteRuntime>>;
  let clock: ReturnType<typeof freezeRuntimeClock>;
  let product: TrialEntity;
  let community: TrialEntity;
  let ownerId: string;
  let otherAccountId: string;

  beforeEach(async () => {
    clock = freezeRuntimeClock(NOW);
    runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    ownerId = world.owner.id;
    const accounts = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.schoolId, world.schoolA.id));
    const [productRow] = await runtime.db
      .select()
      .from(schema.products)
      .where(eq(schema.products.schoolId, world.schoolA.id));
    const [communityRow] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    otherAccountId = accounts[1]!.id;
    const base = { schoolId: world.schoolA.id, schoolAccountId: accounts[0]!.id };
    product = {
      ...base,
      entityType: "product",
      entityPublicId: productRow!.publicId,
      entityId: productRow!.id,
    };
    community = {
      ...base,
      entityType: "community",
      entityPublicId: communityRow!.publicId,
      entityId: communityRow!.id,
    };
  });

  afterEach(async () => {
    await runtime.close();
  });

  async function plan(entity: TrialEntity, kind: "free" | "subscription") {
    const id = uuidv7(clock);
    await runtime.db.insert(schema.storefrontPlans).values({
      id,
      publicId: `pln_${id.slice(-12)}`,
      schoolId: entity.schoolId,
      entityType: entity.entityType,
      entityId: entity.entityPublicId,
      name: kind,
      kind,
      amountMinor: kind === "free" ? 0 : 2500,
      billingInterval: kind === "free" ? null : "month",
      trialDays: kind === "free" ? null : 7,
      createdBy: ownerId,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return id;
  }

  async function attempt(
    entity: TrialEntity,
    planId: string,
    status: schema.CheckoutAttemptStatus = "pending",
    schoolAccountId = entity.schoolAccountId,
  ) {
    const id = uuidv7(clock);
    const common = {
      id,
      publicId: `chk_${id.slice(-12)}`,
      schoolId: entity.schoolId,
      schoolAccountId,
      planId,
      provider: "stripe" as const,
      idempotencyKey: id,
      status,
      currency: "USD",
      amountMinor: 2500,
      createdAt: NOW,
      updatedAt: NOW,
    };
    if (entity.entityType === "product") {
      await runtime.db
        .insert(schema.storefrontCheckoutAttempts)
        .values({ ...common, productId: entity.entityId });
      return { checkout: "storefront" as const, attemptId: id };
    }
    await runtime.db
      .insert(schema.communityCheckoutAttempts)
      .values({ ...common, communityId: entity.entityId });
    return { checkout: "community" as const, attemptId: id };
  }

  async function usages() {
    return runtime.db.select().from(schema.learnerTrialUsages);
  }

  for (const kind of ["product", "community"] as const) {
    const entity = () => (kind === "product" ? product : community);

    const claim = (ref: TrialCheckoutRef, on: TrialEntity = entity()) =>
      claimTrialUsageAtStart(runtime.db, on, ref, clock);
    const holder = (row: typeof schema.learnerTrialUsages.$inferSelect) =>
      kind === "product" ? row.storefrontCheckoutId : row.communityCheckoutId;

    it(`gives one trial per ${kind}: reserve, use, then unavailable`, async () => {
      const planId = await plan(entity(), "subscription");
      expect(await isTrialAvailable(runtime.db, entity())).toBe(true);
      const ref = await attempt(entity(), planId);
      expect(await reserveTrialUsage(runtime.db, entity(), ref, clock)).toBe(true);
      // A reservation alone doesn't use the trial up.
      expect(await isTrialAvailable(runtime.db, entity())).toBe(true);
      expect(await claim(ref)).toBe("used");
      // A repeated trial start changes nothing.
      expect(await claim(ref)).toBe("used");
      expect(await isTrialAvailable(runtime.db, entity())).toBe(false);
      const next = await attempt(entity(), planId);
      expect(await reserveTrialUsage(runtime.db, entity(), next, clock)).toBe(false);
      expect((await usages()).map((u) => u.status)).toEqual(["used"]);
    });

    it(`shares one reservation between ${kind} checkouts started at once`, async () => {
      const planId = await plan(entity(), "subscription");
      const refs = [
        await attempt(entity(), planId),
        await attempt(entity(), planId),
      ];
      expect(
        await Promise.all(
          refs.map((ref) => reserveTrialUsage(runtime.db, entity(), ref, clock)),
        ),
      ).toEqual([true, true]);
      expect(await usages()).toHaveLength(1);
    });

    it(`lets a new ${kind} checkout take over an abandoned reservation`, async () => {
      const planId = await plan(entity(), "subscription");
      const first = await attempt(entity(), planId);
      const second = await attempt(entity(), planId);
      expect(await reserveTrialUsage(runtime.db, entity(), first, clock)).toBe(true);
      expect(await reserveTrialUsage(runtime.db, entity(), second, clock)).toBe(true);
      const rows = await usages();
      expect(rows).toHaveLength(1);
      expect(holder(rows[0]!)).toBe(second.attemptId);
    });

    it(`gives a ${kind} trial to the first attempt that starts, even without the reservation`, async () => {
      const planId = await plan(entity(), "subscription");
      const first = await attempt(entity(), planId);
      const second = await attempt(entity(), planId);
      await reserveTrialUsage(runtime.db, entity(), first, clock);
      await reserveTrialUsage(runtime.db, entity(), second, clock);
      // The first tab's trial starts first: the reservation moves to it.
      expect(await claim(first)).toBe("used");
      const rows = await usages();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "used" });
      expect(holder(rows[0]!)).toBe(first.attemptId);
      // The second tab starts later: the trial is used, so it's cancelled.
      expect(await claim(second)).toBe("not_held");
      expect(await claim(first)).toBe("used");
    });

    it(`starts a ${kind} trial whose reservation was released, or never made`, async () => {
      const planId = await plan(entity(), "subscription");
      const expired = await attempt(entity(), planId);
      await reserveTrialUsage(runtime.db, entity(), expired, clock);
      // Its checkout session expired while the learner was at the provider.
      await releaseTrialUsage(runtime.db, expired, clock);
      expect(await claim(expired)).toBe("used");
      const rows = await usages();
      expect(rows.map((u) => u.status).sort()).toEqual(["released", "used"]);
      expect(holder(rows.find((u) => u.status === "used")!)).toBe(expired.attemptId);

      const other = await attempt(entity(), planId);
      expect(await claim(other)).toBe("not_held");
    });

    it(`starts no ${kind} trial without a live usage once the learner isn't eligible`, async () => {
      const planId = await plan(entity(), "subscription");
      await attempt(entity(), planId, "paid");
      const ref = await attempt(entity(), planId);
      expect(await claim(ref)).toBe("not_held");
      expect(await usages()).toHaveLength(0);
    });

    it(`refuses a ${kind} trial for an erased learner`, async () => {
      const planId = await plan(entity(), "subscription");
      const ref = await attempt(entity(), planId);
      expect(await claim(ref, { ...entity(), schoolAccountId: null } as never)).toBe(
        "not_held",
      );
      expect(await usages()).toHaveLength(0);
    });

    it(`lets only one of two parallel ${kind} trial starts claim a trial nobody reserved`, async () => {
      const planId = await plan(entity(), "subscription");
      const first = await attempt(entity(), planId);
      const second = await attempt(entity(), planId);
      const results = await Promise.all([claim(first), claim(second)]);
      expect(results.sort()).toEqual(["not_held", "used"]);
      expect((await usages()).map((u) => u.status)).toEqual(["used"]);
    });

    it(`claims a ${kind} trial inside a transaction`, async () => {
      const planId = await plan(entity(), "subscription");
      const ref = await attempt(entity(), planId);
      const result = await runtime.db.transaction(async (tx) =>
        claimTrialUsageAtStart(tx as never, entity(), ref, clock),
      );
      expect(result).toBe("used");
    });

    it(`releases a ${kind} reservation when its checkout fails, but never a used trial`, async () => {
      const planId = await plan(entity(), "subscription");
      const failed = await attempt(entity(), planId);
      await reserveTrialUsage(runtime.db, entity(), failed, clock);
      await releaseTrialUsage(runtime.db, failed, clock);
      expect((await usages()).map((u) => u.status)).toEqual(["released"]);
      expect(await isTrialAvailable(runtime.db, entity())).toBe(true);

      const used = await attempt(entity(), planId);
      expect(await reserveTrialUsage(runtime.db, entity(), used, clock)).toBe(true);
      await claim(used);
      await releaseTrialUsage(runtime.db, used, clock);
      expect((await usages()).map((u) => u.status).sort()).toEqual(["released", "used"]);
      expect(await isTrialAvailable(runtime.db, entity())).toBe(false);
    });

    it(`counts earlier paid ${kind} checkouts, but not free ones or other learners'`, async () => {
      const paidPlan = await plan(entity(), "subscription");
      const freePlan = await plan(entity(), "free");
      await attempt(entity(), freePlan, "paid");
      await attempt(entity(), paidPlan, "failed");
      await attempt(entity(), paidPlan, "pending");
      await attempt(entity(), paidPlan, "paid", otherAccountId);
      expect(await isTrialAvailable(runtime.db, entity())).toBe(true);
      for (const status of ["paid", "refunded", "disputed", "trial_started"] as const) {
        const ref = await attempt(entity(), paidPlan, status);
        expect(await isTrialAvailable(runtime.db, entity())).toBe(false);
        const table =
          ref.checkout === "storefront"
            ? schema.storefrontCheckoutAttempts
            : schema.communityCheckoutAttempts;
        await runtime.db
          .update(table)
          .set({ status: "cancelled" })
          .where(eq(table.id, ref.attemptId));
      }
    });
  }

  it("keeps a product trial separate from the community's", async () => {
    const productPlan = await plan(product, "subscription");
    const ref = await attempt(product, productPlan);
    await reserveTrialUsage(runtime.db, product, ref, clock);
    await claimTrialUsageAtStart(runtime.db, product, ref, clock);
    expect(await isTrialAvailable(runtime.db, product)).toBe(false);
    expect(await isTrialAvailable(runtime.db, community)).toBe(true);
  });

  it("refuses a second live usage for the same learner and entity", async () => {
    const planId = await plan(product, "subscription");
    const ref = await attempt(product, planId);
    await reserveTrialUsage(runtime.db, product, ref, clock);
    await expect(
      Promise.resolve(runtime.db.insert(schema.learnerTrialUsages).values({
        id: uuidv7(clock),
        schoolId: product.schoolId,
        schoolAccountId: product.schoolAccountId,
        entityType: "product",
        entityId: product.entityPublicId,
        status: "reserved",
        storefrontCheckoutId: ref.attemptId,
        createdAt: NOW,
        updatedAt: NOW,
      })),
    ).rejects.toThrow();
  });

  it("refuses a trial on a plan that isn't a subscription", async () => {
    await expect(
      Promise.resolve(runtime.db.insert(schema.storefrontPlans).values({
        id: uuidv7(clock),
        publicId: "pln_bad_trial",
        schoolId: product.schoolId,
        entityType: "product",
        entityId: product.entityPublicId,
        name: "One-time",
        kind: "one_time",
        amountMinor: 2500,
        trialDays: 7,
        createdBy: ownerId,
        createdAt: NOW,
        updatedAt: NOW,
      })),
    ).rejects.toThrow();
  });
});
