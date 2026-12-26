type PurchaseLike = {
  resourceType: "product" | "community";
  resourceId: string;
  planKind: "free" | "one_time" | "subscription" | "installment";
  status: "paid" | "refunded" | "disputed" | "failed" | "trialing";
  /** A free trial's end; null for payments. */
  trialEndsAt?: string | null;
  /** When a free trial's access ended, if it did (possibly before its end). */
  trialEndedAt?: string | null;
};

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

/** Paid, or in a free trial that hasn't ended: the purchase gives access. */
export function purchaseGivesAccess(
  purchase: PurchaseLike,
  now: Date = new Date(),
): boolean {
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
 * else.
 */
export function manageSubscriptionLink(
  purchase: PurchaseLike,
  labels: ManageLinkLabels = ENGLISH_MANAGE_LINK_LABELS,
  now: Date = new Date(),
): { href: string; label: string } | null {
  if (purchase.planKind !== "subscription" || !purchaseGivesAccess(purchase, now))
    return null;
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
