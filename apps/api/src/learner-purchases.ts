import { serializeDate } from "@codelitdev/platform";
import type { learnerPurchaseSchema } from "@courselit/api-contract";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { z } from "zod";
import { checkoutItemLinesFor } from "./checkout-add-on.js";
import * as schema from "./db/schema/index.js";
import { isTrialing } from "./learner-trials.js";
import type { AppDb } from "./types.js";

export type LearnerPurchaseDto = z.infer<typeof learnerPurchaseSchema>;

const MAX_PURCHASES = 200;

function purchaseStatus(
  status: "succeeded" | "failed" | "refunded" | "disputed",
): LearnerPurchaseDto["status"] {
  return status === "succeeded" ? "paid" : status;
}

type PurchaseSubscription = NonNullable<LearnerPurchaseDto["subscription"]>;

/**
 * Whether a subscription still renews, for the learner's purchases, or its
 * renewal failed and the provider is retrying it. A trial
 * the learner cancelled keeps its access until it ends, even when the provider
 * (Razorpay) has already cancelled it.
 */
export function purchaseSubscription(
  row: {
    status: "active" | "past_due" | "cancelled" | "expired";
    /** Set once the renewal was stopped, or when it ended. */
    cancelAt: Date | null;
    currentPeriodEnd: Date | null;
    cancelScheduled: boolean;
    /** Billing a move to another community plan replaced. */
    replaced: boolean;
    trialEndsAt: Date | null;
    trialConvertedAt: Date | null;
  },
  now: Date,
): PurchaseSubscription {
  if (row.status === "past_due" && !row.replaced) {
    return { status: "past_due", accessUntil: null };
  }
  const ended = row.status === "cancelled" || row.status === "expired";
  const runsOut =
    !row.replaced &&
    (ended
      ? isTrialing(row, now) &&
        row.cancelAt !== null &&
        row.cancelAt.getTime() > now.getTime()
      : row.cancelScheduled);
  if (runsOut) {
    const until = row.cancelAt ?? row.currentPeriodEnd;
    return { status: "cancelling", accessUntil: until ? serializeDate(until) : null };
  }
  return { status: ended || row.replaced ? "ended" : "active", accessUntil: null };
}

/** The latest subscription of each checkout, keyed by checkout id. */
async function subscriptionsOfCheckouts(
  db: AppDb,
  resourceType: "product" | "community",
  checkoutIds: string[],
  now: Date,
): Promise<Map<string, PurchaseSubscription>> {
  const result = new Map<string, PurchaseSubscription>();
  if (checkoutIds.length === 0) return result;
  const rows =
    resourceType === "product"
      ? (
          await db
            .select()
            .from(schema.storefrontSubscriptions)
            .where(inArray(schema.storefrontSubscriptions.checkoutId, checkoutIds))
            .orderBy(desc(schema.storefrontSubscriptions.createdAt))
        ).map((row) => ({
          ...row,
          cancelScheduled: row.cancelAtPeriodEnd,
          replaced: false,
        }))
      : (
          await db
            .select()
            .from(schema.communitySubscriptions)
            .where(inArray(schema.communitySubscriptions.checkoutId, checkoutIds))
            .orderBy(desc(schema.communitySubscriptions.createdAt))
        ).map((row) => ({
          ...row,
          cancelScheduled: row.cancelAt !== null,
          replaced: row.supersededByCheckoutId !== null,
        }));
  for (const row of rows) {
    if (!result.has(row.checkoutId)) {
      result.set(row.checkoutId, purchaseSubscription(row, now));
    }
  }
  return result;
}

type TrialMembership = {
  status: string;
  sessionId: string | null;
  updatedAt: Date;
} | null;

/**
 * When a trial's access ended early, or null while the trial still gives
 * access: the membership was removed (by staff, or a failed first charge) or
 * another checkout took it over. Never later than the trial end.
 */
function trialAccessEndedAt(
  subscription: { trialEndsAt: Date | null; updatedAt: Date },
  attempt: { publicId: string },
  membership: TrialMembership,
): Date | null {
  if (membership?.status === "active" && membership.sessionId === attempt.publicId) {
    return null;
  }
  const removedAt = membership?.updatedAt ?? subscription.updatedAt;
  const endsAt = subscription.trialEndsAt;
  return endsAt && endsAt.getTime() < removedAt.getTime() ? endsAt : removedAt;
}

/** The row for a free trial that hasn't converted: nothing paid yet. */
function trialPurchase(
  subscription: {
    publicId: string;
    trialEndsAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  },
  attempt: { publicId: string; currency: string },
  plan: { name: string; kind: LearnerPurchaseDto["planKind"] },
  membership: TrialMembership,
) {
  const endedAt = trialAccessEndedAt(subscription, attempt, membership);
  return {
    id: subscription.publicId,
    orderId: attempt.publicId,
    paymentId: null,
    planName: plan.name,
    planKind: plan.kind,
    amountMinor: 0,
    refundedAmountMinor: 0,
    couponCode: null,
    discountAmountMinor: 0,
    currency: attempt.currency,
    status: "trialing" as const,
    purchasedAt: serializeDate(subscription.createdAt),
    trialEndsAt: subscription.trialEndsAt
      ? serializeDate(subscription.trialEndsAt)
      : null,
    trialEndedAt: endedAt ? serializeDate(endedAt) : null,
    sortAt: subscription.createdAt.getTime(),
  };
}

/** Everything the signed-in learner paid this school, newest first, and
 * their free trials that haven't converted (a converted trial shows as its
 * payments). Only their own purchases at this school are ever read. */
export async function listLearnerPurchases(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; now: Date },
): Promise<LearnerPurchaseDto[]> {
  const products = await db
    .select({
      invoice: schema.storefrontInvoices,
      payment: schema.storefrontPayments,
      attempt: schema.storefrontCheckoutAttempts,
      product: schema.products,
      plan: schema.storefrontPlans,
    })
    .from(schema.storefrontInvoices)
    .innerJoin(
      schema.storefrontPayments,
      eq(schema.storefrontPayments.id, schema.storefrontInvoices.paymentId),
    )
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(schema.storefrontCheckoutAttempts.id, schema.storefrontInvoices.checkoutId),
    )
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, input.schoolAccountId),
      ),
    )
    .orderBy(desc(schema.storefrontPayments.occurredAt))
    .limit(MAX_PURCHASES);
  const communities = await db
    .select({
      invoice: schema.communityInvoices,
      payment: schema.communityPayments,
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
    })
    .from(schema.communityInvoices)
    .innerJoin(
      schema.communityPayments,
      eq(schema.communityPayments.id, schema.communityInvoices.paymentId),
    )
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityInvoices.checkoutId),
    )
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.communityCheckoutAttempts.schoolAccountId, input.schoolAccountId),
      ),
    )
    .orderBy(desc(schema.communityPayments.occurredAt))
    .limit(MAX_PURCHASES);
  const productTrials = await db
    .select({
      subscription: schema.storefrontSubscriptions,
      attempt: schema.storefrontCheckoutAttempts,
      product: schema.products,
      plan: schema.storefrontPlans,
      membership: {
        status: schema.learnerMemberships.status,
        sessionId: schema.learnerMemberships.sessionId,
        updatedAt: schema.learnerMemberships.updatedAt,
      },
    })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontSubscriptions.checkoutId,
      ),
    )
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
    )
    .leftJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.storefrontCheckoutAttempts.membershipId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, input.schoolAccountId),
        isNotNull(schema.storefrontSubscriptions.trialEndsAt),
        isNull(schema.storefrontSubscriptions.trialConvertedAt),
      ),
    )
    .orderBy(desc(schema.storefrontSubscriptions.createdAt))
    .limit(MAX_PURCHASES);
  const communityTrials = await db
    .select({
      subscription: schema.communitySubscriptions,
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
      membership: {
        status: schema.learnerMemberships.status,
        sessionId: schema.learnerMemberships.sessionId,
        updatedAt: schema.learnerMemberships.updatedAt,
      },
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
    )
    .leftJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.communityCheckoutAttempts.membershipId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.communityCheckoutAttempts.schoolAccountId, input.schoolAccountId),
        isNotNull(schema.communitySubscriptions.trialEndsAt),
        isNull(schema.communitySubscriptions.trialConvertedAt),
      ),
    )
    .orderBy(desc(schema.communitySubscriptions.createdAt))
    .limit(MAX_PURCHASES);

  const subscriptionCheckouts = (
    rows: Array<{ attempt: { id: string }; plan: { kind: string } }>,
  ) => [
    ...new Set(
      rows
        .filter((row) => row.plan.kind === "subscription" || row.plan.kind === "installment")
        .map((row) => row.attempt.id),
    ),
  ];
  // Installments don't renew, so they only say when a payment is overdue.
  const subscriptionOf = (
    subscriptions: Map<string, PurchaseSubscription>,
    row: { attempt: { id: string }; plan: { kind: string } },
  ) => {
    const subscription = subscriptions.get(row.attempt.id) ?? null;
    return row.plan.kind === "installment" && subscription?.status !== "past_due"
      ? null
      : subscription;
  };
  const [productSubscriptions, communitySubscriptions] = await Promise.all([
    subscriptionsOfCheckouts(
      db,
      "product",
      subscriptionCheckouts([...products, ...productTrials]),
      input.now,
    ),
    subscriptionsOfCheckouts(
      db,
      "community",
      subscriptionCheckouts([...communities, ...communityTrials]),
      input.now,
    ),
  ]);
  const [productLines, communityLines] = await Promise.all([
    checkoutItemLinesFor(db, "storefront", [
      ...new Set([...products, ...productTrials].map((row) => row.attempt.id)),
    ]),
    checkoutItemLinesFor(db, "community", [
      ...new Set([...communities, ...communityTrials].map((row) => row.attempt.id)),
    ]),
  ]);
  const items: Array<LearnerPurchaseDto & { sortAt: number }> = [
    ...products.map((row) => ({
      id: row.invoice.publicId,
      orderId: row.attempt.publicId,
      paymentId: row.payment.publicId,
      resourceType: "product" as const,
      resourceId: row.product.publicId,
      title: row.product.title,
      productKind: row.product.kind,
      productSlug: row.product.slug,
      items: productLines.get(row.attempt.id) ?? [],
      subscription: subscriptionOf(productSubscriptions, row),
      planName: row.plan.name,
      planKind: row.plan.kind,
      amountMinor: row.payment.amountMinor,
      refundedAmountMinor: row.payment.refundedAmountMinor,
      couponCode: row.payment.couponCode,
      discountAmountMinor: row.payment.discountAmountMinor,
      currency: row.payment.currency,
      status: purchaseStatus(row.payment.status),
      purchasedAt: serializeDate(row.payment.occurredAt),
      trialEndsAt: null,
      trialEndedAt: null,
      sortAt: row.payment.occurredAt.getTime(),
    })),
    ...communities.map((row) => ({
      id: row.invoice.publicId,
      orderId: row.attempt.publicId,
      paymentId: row.payment.publicId,
      resourceType: "community" as const,
      resourceId: row.community.publicId,
      title: row.community.name,
      productKind: null,
      productSlug: null,
      items: communityLines.get(row.attempt.id) ?? [],
      subscription: subscriptionOf(communitySubscriptions, row),
      planName: row.plan.name,
      planKind: row.plan.kind,
      amountMinor: row.payment.amountMinor,
      refundedAmountMinor: row.payment.refundedAmountMinor,
      couponCode: row.payment.couponCode,
      discountAmountMinor: row.payment.discountAmountMinor,
      currency: row.payment.currency,
      status: purchaseStatus(row.payment.status),
      purchasedAt: serializeDate(row.payment.occurredAt),
      trialEndsAt: null,
      trialEndedAt: null,
      sortAt: row.payment.occurredAt.getTime(),
    })),
    ...productTrials.map((row) => ({
      ...trialPurchase(row.subscription, row.attempt, row.plan, row.membership),
      resourceType: "product" as const,
      resourceId: row.product.publicId,
      title: row.product.title,
      productKind: row.product.kind,
      productSlug: row.product.slug,
      items: productLines.get(row.attempt.id) ?? [],
      subscription: subscriptionOf(productSubscriptions, row),
    })),
    ...communityTrials.map((row) => ({
      ...trialPurchase(row.subscription, row.attempt, row.plan, row.membership),
      resourceType: "community" as const,
      resourceId: row.community.publicId,
      title: row.community.name,
      productKind: null,
      productSlug: null,
      items: communityLines.get(row.attempt.id) ?? [],
      subscription: subscriptionOf(communitySubscriptions, row),
    })),
  ];
  return items
    .sort((a, b) => b.sortAt - a.sortAt)
    .slice(0, MAX_PURCHASES)
    .map(({ sortAt: _sortAt, ...item }) => item);
}
