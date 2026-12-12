import { communityPlansIncludingProduct } from "@/lib/community-plans";

/**
 * The community's plans that also give a product, offered at the product's
 * checkout like on its sales page (#1083). Picking one switches the checkout
 * to the community.
 */
export type CheckoutCommunityOffer = { communityId: string; planIds: string[] };

type OfferPlan = {
  id: string;
  includesAllProducts?: boolean | null;
  includedProducts?: string[] | null;
};

/**
 * The plans a product checkout lists: the product's own, then the community
 * plans that include the product (a plan already listed is not repeated).
 */
export function productCheckoutPlans<T extends OfferPlan>(
  productId: string,
  productPlans: T[],
  communityPlans: T[],
): { plans: T[]; communityPlanIds: string[] } {
  const own = new Set(productPlans.map((plan) => plan.id));
  const extra = communityPlansIncludingProduct(productId, communityPlans).filter(
    (plan) => !own.has(plan.id),
  );
  return {
    plans: [...productPlans, ...extra],
    communityPlanIds: extra.map((plan) => plan.id),
  };
}

/** What a new checkout session for `planId` is for: the product, or the community offering the plan. */
export function checkoutSessionTarget(
  session: { resourceType: "product" | "community"; resourceId: string },
  planId: string,
  offer: CheckoutCommunityOffer | null,
): { productId: string } | { communityId: string } {
  if (session.resourceType === "community") return { communityId: session.resourceId };
  if (offer?.planIds.includes(planId)) return { communityId: offer.communityId };
  return { productId: session.resourceId };
}
