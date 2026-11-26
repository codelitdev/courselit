type PurchaseLike = {
  resourceType: "product" | "community";
  resourceId: string;
  planKind: "free" | "one_time" | "subscription" | "installment";
  status: "paid" | "refunded" | "disputed" | "failed";
};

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
 * Where a learner manages a subscription bought from this school: the
 * product's card on My products, or the community's menu on the feed, where
 * leaving also cancels the billing. Null for anything else.
 */
export function manageSubscriptionLink(
  purchase: PurchaseLike,
  labels: ManageLinkLabels = ENGLISH_MANAGE_LINK_LABELS,
): { href: string; label: string } | null {
  if (purchase.planKind !== "subscription" || purchase.status !== "paid") return null;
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
