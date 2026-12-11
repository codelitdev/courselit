/**
 * What the thank-you page after checkout leads with: the name of what was
 * bought, and a button worded for it. The order reference stays secondary.
 */
export type ThankYouResource = {
  resourceType: "product" | "community";
  productKind: "course" | "download" | null;
  productTitle: string | null;
  communityName: string | null;
};

/** The `checkout.status.*` message on the button that opens the purchase. */
export type ThankYouAction = "startLearning" | "openDownload" | "goToCommunity";

export function thankYouAction(resource: ThankYouResource): ThankYouAction {
  if (resource.resourceType === "community") return "goToCommunity";
  return resource.productKind === "download" ? "openDownload" : "startLearning";
}

/** The product or community name, preferring the freshly loaded title. */
export function thankYouResourceName(
  resource: ThankYouResource,
  loadedTitle?: string | null,
): string | null {
  const name =
    loadedTitle?.trim() ||
    (resource.resourceType === "community"
      ? resource.communityName
      : resource.productTitle
    )?.trim();
  return name || null;
}

/** A checkout attempt's state, as the checkout session reports it. */
export type CheckoutAttemptStatus =
  | "pending"
  | "paid"
  | "trial_started"
  | "failed"
  | "cancelled"
  | "refunded"
  | "disputed";

/** The checkout went through: paid, or a free trial started (nothing paid yet). */
export function checkoutSucceeded(status: CheckoutAttemptStatus | null): boolean {
  return status === "paid" || status === "trial_started";
}

/** The `checkout.status.*` heading of the thank-you page. */
export function thankYouTitleKey(
  status: CheckoutAttemptStatus | null,
  awaitingApproval: boolean,
): "requestSent" | "thankYouTrial" | "thankYouPurchase" | "thankYouOrder" {
  if (awaitingApproval) return "requestSent";
  if (status === "trial_started") return "thankYouTrial";
  return status === "paid" ? "thankYouPurchase" : "thankYouOrder";
}

/** The `checkout.status.*` message under the heading. */
export function thankYouMessageKey(
  status: CheckoutAttemptStatus | null,
  awaitingApproval: boolean,
):
  | "paidAwaitingApproval"
  | "paid"
  | "trialStarted"
  | "pending"
  | "failed"
  | "cancelled"
  | "refunded"
  | "underReview" {
  if (awaitingApproval) return "paidAwaitingApproval";
  switch (status ?? "pending") {
    case "paid":
      return "paid";
    case "trial_started":
      return "trialStarted";
    case "pending":
      return "pending";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "refunded":
      return "refunded";
    default:
      return "underReview";
  }
}
