import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import type { z } from "zod";
import type {
  checkoutItemLineSchema,
  checkoutSessionOrderBumpSchema,
} from "@courselit/api-contract";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ActivityType, recordActivity } from "./activities.js";
import { type ResolvedOrderBump, resolveOrderBumps } from "./checkout-offers.js";
import * as schema from "./db/schema/index.js";
import {
  findLearnerMembership,
  type LearnerMembershipRow,
  unstageLearnerMembership,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import { type EndedCheckout, endProductAccess } from "./standing-purchases.js";
import type { AppDb } from "./types.js";

/**
 * The add-on side of a checkout: the offer a checkout can sell, the line it
 * adds, and the membership that line grants, keeps or takes back alongside
 * the plan being bought.
 */

type PlanRow = typeof schema.storefrontPlans.$inferSelect;
type ItemRow = typeof schema.checkoutItems.$inferSelect;

export type CheckoutSessionOrderBump = z.infer<typeof checkoutSessionOrderBumpSchema>;
export type CheckoutItemLine = z.infer<typeof checkoutItemLineSchema>;

/** A product or community checkout attempt, by its internal id. */
export type CheckoutRef = { checkout: "storefront" | "community"; attemptId: string };

/** An offer checkout can sell now, with its add-on plan and price. */
export type SellableOrderBump = ResolvedOrderBump & {
  addOnPlan: PlanRow;
  listAmountMinor: number;
  amountMinor: number;
};

export type OrderBumpRefusal = "order_bump_unavailable" | "order_bump_already_owned";

function itemOfAttempt(ref: CheckoutRef) {
  return ref.checkout === "storefront"
    ? eq(schema.checkoutItems.storefrontCheckoutId, ref.attemptId)
    : eq(schema.checkoutItems.communityCheckoutId, ref.attemptId);
}

/** Whether the learner can already open the product, directly or through a
 * community plan that includes it. */
export async function hasActiveProductAccess(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  productPublicId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, productPublicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The offer on `plan` that checkout can sell: shown, switched on and priced. */
export async function sellableOrderBump(
  db: AppDb,
  input: { schoolId: string; plan: PlanRow; currency: string },
): Promise<SellableOrderBump | null> {
  const resolved = (
    await resolveOrderBumps(db, input.schoolId, [input.plan], input.currency)
  ).get(input.plan.id);
  if (
    !resolved ||
    !resolved.offer.enabled ||
    resolved.unavailableReason !== null ||
    !resolved.addOnPlan ||
    !resolved.listAmountMinor ||
    !resolved.amountMinor
  ) {
    return null;
  }
  return resolved as SellableOrderBump;
}

/**
 * The offer a checkout session shows: the sellable one, unless the signed-in
 * learner (when there is one) already has the add-on product.
 */
export async function sessionOrderBump(
  db: AppDb,
  input: {
    schoolId: string;
    plan: PlanRow;
    currency: string;
    schoolAccountId: string | null;
  },
): Promise<SellableOrderBump | null> {
  const bump = await sellableOrderBump(db, input);
  if (!bump) return null;
  if (
    input.schoolAccountId &&
    (await hasActiveProductAccess(
      db,
      input.schoolId,
      input.schoolAccountId,
      bump.addOnProduct.publicId,
    ))
  ) {
    return null;
  }
  return bump;
}

export function sessionOrderBumpDto(
  bump: SellableOrderBump,
  selected: boolean,
): CheckoutSessionOrderBump {
  return {
    id: bump.offer.publicId,
    headline: bump.offer.headline,
    description: bump.offer.description,
    product: {
      id: bump.addOnProduct.publicId,
      title: bump.addOnProduct.title,
      kind: bump.addOnProduct.kind,
      featuredImage: bump.addOnProduct.featuredImage ?? null,
    },
    listAmountMinor: bump.listAmountMinor,
    amountMinor: bump.amountMinor,
    selected,
  };
}

/**
 * The add-on to charge when payment starts, if the learner ticked one. It
 * must still be the offer they ticked and still be sellable, and the learner
 * must not own its product by now (they may have signed in after ticking).
 * It is charged at the offer's current price, like the plan itself: if the
 * creator changed the price meanwhile, the provider's payment page shows the
 * new total before the learner pays.
 */
export async function orderBumpForStart(
  db: AppDb,
  input: {
    schoolId: string;
    plan: PlanRow;
    currency: string;
    offerId: string | null | undefined;
    schoolAccountId: string;
  },
): Promise<
  { ok: true; value: SellableOrderBump | null } | { ok: false; reason: OrderBumpRefusal }
> {
  if (!input.offerId) return { ok: true, value: null };
  const bump = await sellableOrderBump(db, input);
  if (!bump || bump.offer.id !== input.offerId) {
    return { ok: false, reason: "order_bump_unavailable" };
  }
  if (
    await hasActiveProductAccess(
      db,
      input.schoolId,
      input.schoolAccountId,
      bump.addOnProduct.publicId,
    )
  ) {
    return { ok: false, reason: "order_bump_already_owned" };
  }
  return { ok: true, value: bump };
}

export type StagedAddOn = {
  membershipId: string;
  /** How the add-on membership was before checkout staged it, if it existed. */
  previous: LearnerMembershipRow | null;
};

/**
 * Write the add-on line of a new checkout and stage a pending membership for
 * its product, the same way the plan's own membership is staged.
 */
export async function stageAddOn(
  db: AppDb,
  input: {
    ref: CheckoutRef;
    attempt: { publicId: string; schoolId: string; currency: string };
    schoolAccountId: string;
    bump: SellableOrderBump;
  },
  clock: Clock,
): Promise<StagedAddOn> {
  const { bump } = input;
  const previous = await findLearnerMembership(db, {
    schoolId: input.attempt.schoolId,
    schoolAccountId: input.schoolAccountId,
    entityType: "product",
    entityId: bump.addOnProduct.publicId,
  });
  const membership = await upsertLearnerMembership(
    db,
    {
      schoolId: input.attempt.schoolId,
      schoolAccountId: input.schoolAccountId,
      entityType: "product",
      entityId: bump.addOnProduct.publicId,
      paymentPlanId: bump.addOnPlan.publicId,
      status: "pending",
      subscriptionId: null,
      subscriptionMethod: null,
      sessionId: input.attempt.publicId,
    },
    clock,
  );
  await db.insert(schema.checkoutItems).values({
    id: uuidv7(clock),
    publicId: createPublicId("cki", clock),
    schoolId: input.attempt.schoolId,
    storefrontCheckoutId: input.ref.checkout === "storefront" ? input.ref.attemptId : null,
    communityCheckoutId: input.ref.checkout === "community" ? input.ref.attemptId : null,
    role: "add_on",
    entityType: "product",
    productId: bump.addOnProduct.id,
    communityId: null,
    planId: bump.addOnPlan.id,
    offerId: bump.offer.id,
    membershipId: membership.id,
    currency: input.attempt.currency,
    listAmountMinor: bump.listAmountMinor,
    amountMinor: bump.amountMinor,
    discountAmountMinor: 0,
    createdAt: clock.now(),
  });
  return { membershipId: membership.id, previous };
}

/** Undo `stageAddOn`'s membership when the provider refused the checkout. */
export async function unstageAddOn(db: AppDb, staged: StagedAddOn | null): Promise<void> {
  if (!staged) return;
  await unstageLearnerMembership(db, staged.membershipId, staged.previous);
}

async function addOnItem(db: AppDb, ref: CheckoutRef) {
  const rows = await db
    .select({
      item: schema.checkoutItems,
      product: schema.products,
      plan: schema.storefrontPlans,
    })
    .from(schema.checkoutItems)
    .innerJoin(schema.products, eq(schema.products.id, schema.checkoutItems.productId))
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.checkoutItems.planId),
    )
    .where(and(itemOfAttempt(ref), eq(schema.checkoutItems.role, "add_on")))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * What the learner paid for the checkout's add-on, or 0 without one. A
 * payment covers every item, so the plan's own share is the rest.
 */
export async function addOnAmountMinor(db: AppDb, ref: CheckoutRef): Promise<number> {
  const found = await addOnItem(db, ref);
  return found ? found.item.amountMinor - found.item.discountAmountMinor : 0;
}

/**
 * Give the learner the add-on once its checkout is paid. Safe to repeat:
 * a retried webhook finds the membership already active.
 */
export async function activateAddOn(
  db: AppDb,
  input: {
    ref: CheckoutRef;
    schoolId: string;
    schoolAccountId: string | null;
    attemptPublicId: string;
    /** Record the purchase on the learner's activity (first payment only). */
    recordPurchase: boolean;
  },
  clock: Clock,
): Promise<void> {
  if (!input.schoolAccountId) return;
  const found = await addOnItem(db, input.ref);
  if (!found) return;
  const membership = await upsertLearnerMembership(
    db,
    {
      schoolId: input.schoolId,
      schoolAccountId: input.schoolAccountId,
      entityType: "product",
      entityId: found.product.publicId,
      paymentPlanId: found.plan.publicId,
      status: "active",
      sessionId: input.attemptPublicId,
    },
    clock,
  );
  if (found.item.membershipId !== membership.id) {
    await db
      .update(schema.checkoutItems)
      .set({ membershipId: membership.id })
      .where(eq(schema.checkoutItems.id, found.item.id));
  }
  if (input.recordPurchase) {
    await recordActivity(
      db,
      {
        schoolId: input.schoolId,
        actorId: input.schoolAccountId,
        type: ActivityType.PURCHASED,
        entityId: found.product.publicId,
        metadata: {
          amountMinor: found.item.amountMinor,
          currency: found.item.currency,
          purchaseId: input.attemptPublicId,
        },
      },
      clock,
    );
  }
}

/**
 * Take the add-on back with the plan: the payment failed, or the whole
 * payment was refunded or disputed. Every item of a checkout shares its fate.
 */
export async function revokeAddOn(
  db: AppDb,
  ref: { checkout: CheckoutRef["checkout"]; attempt: EndedCheckout & { id: string } },
  status: "expired" | "payment_failed" | "rejected",
  clock: Clock,
): Promise<void> {
  const found = await addOnItem(db, {
    checkout: ref.checkout,
    attemptId: ref.attempt.id,
  });
  if (!found?.item.membershipId) return;
  await endProductAccess(db, found.item.membershipId, ref.attempt, status, clock, {
    cancelSubscription: false,
  });
}

/** A checkout's lines, the plan first, as the learner and their receipt show them. */
export async function checkoutItemLines(
  db: AppDb,
  ref: CheckoutRef,
): Promise<CheckoutItemLine[]> {
  return (await checkoutItemLinesFor(db, ref.checkout, [ref.attemptId])).get(ref.attemptId) ?? [];
}

/** The lines of several checkouts of one kind, keyed by checkout id. */
export async function checkoutItemLinesFor(
  db: AppDb,
  checkout: CheckoutRef["checkout"],
  attemptIds: string[],
): Promise<Map<string, CheckoutItemLine[]>> {
  const byAttempt = new Map<string, CheckoutItemLine[]>();
  if (attemptIds.length === 0) return byAttempt;
  const column =
    checkout === "storefront"
      ? schema.checkoutItems.storefrontCheckoutId
      : schema.checkoutItems.communityCheckoutId;
  const rows = await db
    .select({
      item: schema.checkoutItems,
      productTitle: schema.products.title,
      communityName: schema.communities.name,
      planName: schema.storefrontPlans.name,
    })
    .from(schema.checkoutItems)
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.checkoutItems.planId),
    )
    .leftJoin(schema.products, eq(schema.products.id, schema.checkoutItems.productId))
    .leftJoin(
      schema.communities,
      eq(schema.communities.id, schema.checkoutItems.communityId),
    )
    .where(inArray(column, attemptIds))
    .orderBy(asc(schema.checkoutItems.createdAt));
  for (const { item, productTitle, communityName, planName } of rows) {
    const attemptId =
      checkout === "storefront" ? item.storefrontCheckoutId! : item.communityCheckoutId!;
    const lines = byAttempt.get(attemptId) ?? [];
    lines.push(toLine(item, productTitle ?? communityName ?? "", planName));
    byAttempt.set(attemptId, lines);
  }
  for (const lines of byAttempt.values()) {
    lines.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "main" ? -1 : 1));
  }
  return byAttempt;
}

function toLine(item: ItemRow, title: string, planName: string): CheckoutItemLine {
  return {
    kind: item.role,
    title,
    planName,
    amountMinor: item.amountMinor,
    discountAmountMinor: item.discountAmountMinor,
  };
}
