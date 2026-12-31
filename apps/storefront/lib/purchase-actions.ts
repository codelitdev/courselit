type PurchaseLike = {
  resourceType: "product" | "community";
  resourceId: string;
  planKind: "free" | "one_time" | "subscription" | "installment";
  status: "paid" | "refunded" | "disputed" | "failed" | "trialing";
  /** A free trial's end; null for payments. */
  trialEndsAt?: string | null;
  /** When a free trial's access ended, if it did (possibly before its end). */
  trialEndedAt?: string | null;
  /** Whether the subscription behind it still renews; null for other plans. */
  subscription?: {
    status: "active" | "cancelling" | "past_due" | "ended";
    accessUntil: string | null;
  } | null;
};

/** What to say about a subscription or trial that no longer renews, or can't. */
export type CancellationNote =
  | { key: "cancelledUntil"; date: string }
  | { key: "cancelledPeriodEnd" }
  | { key: "pastDue" }
  | { key: "subscriptionEnded" };

/**
 * The note for a cancelled, overdue or ended subscription, or null while it renews. A
 * refunded payment says so already, and a trial that ended has its own line.
 */
export function cancellationNote(
  purchase: PurchaseLike,
  now: Date = new Date(),
): CancellationNote | null {
  const { subscription } = purchase;
  if (paymentOverdue(purchase)) return { key: "pastDue" };
  if (!subscription || !purchaseGivesAccess({ ...purchase, subscription: null }, now)) {
    return null;
  }
  if (subscription.status === "ended") return { key: "subscriptionEnded" };
  if (subscription.status !== "cancelling") return null;
  return subscription.accessUntil
    ? { key: "cancelledUntil", date: subscription.accessUntil }
    : { key: "cancelledPeriodEnd" };
}

/** The last payment failed and is being retried; there is no access meanwhile. */
function paymentOverdue(purchase: PurchaseLike): boolean {
  return (
    purchase.subscription?.status === "past_due" &&
    (purchase.status === "paid" || purchase.status === "trialing")
  );
}

/**
 * The API call that stops an overdue subscription. Its product or community is
 * closed to the learner, so the purchase is the only place they can stop it.
 * Null when nothing is overdue, or for a product's installment plan, which
 * learners can't cancel.
 */
export function cancelOverduePath(purchase: PurchaseLike): string | null {
  if (!paymentOverdue(purchase)) return null;
  const id = encodeURIComponent(purchase.resourceId);
  if (purchase.resourceType === "community") {
    return `/api/v1/learner/communities/${id}/leave`;
  }
  return purchase.planKind === "subscription"
    ? `/api/v1/learner/products/${id}/subscription/cancel`
    : null;
}

/**
 * The ids of each order's latest purchase. `purchases` is newest first. A
 * subscription's payments share one order, and only the latest one says that
 * it was cancelled.
 */
export function latestOfEachOrder(
  purchases: ReadonlyArray<{ id: string; orderId: string }>,
): Set<string> {
  const seen = new Set<string>();
  return new Set(
    purchases.flatMap((purchase) => {
      if (seen.has(purchase.orderId)) return [];
      seen.add(purchase.orderId);
      return [purchase.id];
    }),
  );
}

/**
 * A free trial whose access is gone: its end passed without a payment, or
 * its access was removed earlier. It offers nothing to open or manage.
 */
export function trialEnded(purchase: PurchaseLike, now: Date = new Date()): boolean {
  if (purchase.status !== "trialing") return false;
  if (purchase.trialEndedAt) return true;
  return (
    Boolean(purchase.trialEndsAt) &&
    new Date(purchase.trialEndsAt!).getTime() <= now.getTime()
  );
}

/** The date a free trial's row shows: when it ended, or when it will. */
export function trialDate(purchase: PurchaseLike): string | null {
  return purchase.trialEndedAt ?? purchase.trialEndsAt ?? null;
}

/**
 * Paid, or in a free trial that hasn't ended: the purchase gives access,
 * unless it was for a subscription that has ended or is overdue since.
 */
export function purchaseGivesAccess(
  purchase: PurchaseLike,
  now: Date = new Date(),
): boolean {
  const subscription = purchase.subscription?.status;
  if (subscription === "ended" || subscription === "past_due") return false;
  return (
    purchase.status === "paid" ||
    (purchase.status === "trialing" && !trialEnded(purchase, now))
  );
}

/**
 * Something the learner got on a free plan. Its order is stored as paid, but
 * a "Paid" badge is wrong for something that cost nothing.
 */
export function gotForFree(
  purchase: Pick<PurchaseLike, "planKind" | "status"> & { amountMinor: number },
): boolean {
  return (
    purchase.planKind === "free" &&
    purchase.status === "paid" &&
    purchase.amountMinor === 0
  );
}

/** Element id of a product's card on My products, so links can scroll to it. */
export function productCardAnchor(productId: string): string {
  return `product-${productId}`;
}

/** Labels of the manage links, in the school's language. */
export type ManageLinkLabels = { manageMembership: string; manageSubscription: string };

export const ENGLISH_MANAGE_LINK_LABELS: ManageLinkLabels = {
  manageMembership: "Manage membership",
  manageSubscription: "Manage subscription",
};

/**
 * Where a learner manages a subscription bought from this school, or a free
 * trial still running: the product's card on My products, or the community's
 * menu on the feed, where leaving also cancels the billing. Null for anything
 * else, including a subscription already cancelled: nothing is left to manage.
 */
export function manageSubscriptionLink(
  purchase: PurchaseLike,
  labels: ManageLinkLabels = ENGLISH_MANAGE_LINK_LABELS,
  now: Date = new Date(),
): { href: string; label: string } | null {
  if (purchase.planKind !== "subscription" || !purchaseGivesAccess(purchase, now))
    return null;
  if (purchase.subscription?.status === "cancelling") return null;
  if (purchase.resourceType === "community") {
    return { href: "/dashboard", label: labels.manageMembership };
  }
  return {
    href: `/dashboard/products#${productCardAnchor(purchase.resourceId)}`,
    label: labels.manageSubscription,
  };
}

/** Paid, with part of the money given back; access is unchanged. */
export function partlyRefunded(purchase: {
  status: PurchaseLike["status"];
  refundedAmountMinor: number;
}): boolean {
  return purchase.status === "paid" && purchase.refundedAmountMinor > 0;
}
