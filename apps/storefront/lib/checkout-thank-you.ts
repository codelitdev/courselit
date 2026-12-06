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
