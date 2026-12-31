export type CustomerActionError = {
  message?: string;
  details?: { reason?: string };
};

/** Why cancelling a subscription or removing access was refused, in plain words. */
export function customerActionError(
  kind: "cancel" | "remove",
  body: CustomerActionError | null,
): string {
  if (body?.details?.reason === "access_from_community_plan") {
    return "This access comes from a community plan that includes this product. To end it, remove the person from the community or take the product out of the plan.";
  }
  return (
    body?.message ??
    (kind === "cancel"
      ? "Unable to cancel the subscription."
      : "Unable to remove access.")
  );
}
