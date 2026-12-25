import { communityPlansIncludingProduct } from "@/lib/community-plans";
import { upgradeCheckoutPlans } from "@/lib/locked-spaces";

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

/**
 * What a new checkout session for `planId` is for. A checkout that began at a
 * product (`productId`) keeps offering that product's own plans even after the
 * buyer picked a community plan, so they can go back (#1285).
 */
export function checkoutSessionTarget(
  session: {
    resourceType: "product" | "community";
    resourceId: string;
    planId: string;
  },
  planId: string,
  offer: CheckoutCommunityOffer | null,
  productId: string | null,
): { productId: string } | { communityId: string } {
  if (offer?.planIds.includes(planId)) return { communityId: offer.communityId };
  if (productId && planId !== session.planId) return { productId };
  return session.resourceType === "community"
    ? { communityId: session.resourceId }
    : { productId: session.resourceId };
}

/**
 * The plans to show an upgrading community member: at a product's checkout the
 * product's own plans always stay, and only community plans are narrowed.
 */
export function visibleCheckoutPlans<
  T extends OfferPlan & { type: string; amountMinor: number },
>(
  plans: T[],
  offer: CheckoutCommunityOffer | null,
  upgradeFromPlanId: string | null,
): T[] {
  if (!offer) return upgradeCheckoutPlans(plans, upgradeFromPlanId);
  const community = plans.filter((plan) => offer.planIds.includes(plan.id));
  const kept = new Set(upgradeCheckoutPlans(community, upgradeFromPlanId));
  return plans.filter((plan) => !offer.planIds.includes(plan.id) || kept.has(plan));
}

const PRODUCT_KEY_PREFIX = "checkout-product:";

/** Remembers, in this tab, the product a community checkout was reached from. */
export function rememberCheckoutProduct(sessionId: string, productId: string) {
  try {
    window.sessionStorage.setItem(PRODUCT_KEY_PREFIX + sessionId, productId);
  } catch {
    // Without storage a reload shows the community's own plans.
  }
}

export function rememberedCheckoutProduct(sessionId: string): string | null {
  try {
    return window.sessionStorage.getItem(PRODUCT_KEY_PREFIX + sessionId);
  } catch {
    return null;
  }
}
