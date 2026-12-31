/**
 * Plan-locked spaces (issue #985): community spaces a member's plan doesn't
 * open are listed to them, locked, with the plans that would open them.
 */

type SidebarSpace = {
  id: string;
  name: string;
  logo?: string | null;
  position?: number;
  productId?: string | null;
};

/**
 * The community's spaces for the sidebar, the ones the member can open and the
 * locked ones together, in the school's order. Course discussions are listed
 * apart and never locked.
 */
export function sidebarCommunitySpaces<Space extends SidebarSpace>(
  open: ReadonlyArray<Space>,
  locked: ReadonlyArray<Space>,
): Array<Space & { locked: boolean }> {
  return [
    ...open.filter((space) => !space.productId).map((space) => ({ ...space, locked: false })),
    ...locked.map((space) => ({ ...space, locked: true })),
  ].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}

/** The plans on sale that open a locked space, in the community's order. */
export function upgradePlansFor<Plan extends { id: string }>(
  plans: ReadonlyArray<Plan>,
  upgradePlanIds: ReadonlyArray<string>,
): Plan[] {
  const wanted = new Set(upgradePlanIds);
  return plans.filter((plan) => wanted.has(plan.id));
}

/**
 * How the community checkout treats a learner who is already a member. An
 * active member checking out a different paid plan is upgrading; on the same
 * plan, or a free one, they already have what it gives.
 */
export function communityCheckoutAccess(input: {
  membership: { status?: string; paymentPlanId?: string | null } | null | undefined;
  planId: string;
  planIsFree: boolean;
}): { status: "active" | "rejected" | "pending" | null; upgradeFromPlanId: string | null } {
  const status = input.membership?.status;
  if (status === "rejected" || status === "pending") {
    return { status, upgradeFromPlanId: null };
  }
  if (status !== "active") return { status: null, upgradeFromPlanId: null };
  const current = input.membership?.paymentPlanId ?? null;
  if (current && current !== input.planId && !input.planIsFree) {
    return { status: null, upgradeFromPlanId: current };
  }
  return { status: "active", upgradeFromPlanId: null };
}

/** The plans an upgrading member can pick: paid ones other than their own. */
export function upgradeCheckoutPlans<Plan extends { id: string; type: string; amountMinor: number }>(
  plans: ReadonlyArray<Plan>,
  upgradeFromPlanId: string | null,
): Plan[] {
  if (!upgradeFromPlanId) return [...plans];
  return plans.filter(
    (plan) => plan.id !== upgradeFromPlanId && plan.type !== "free" && plan.amountMinor > 0,
  );
}

/**
 * Whether the plan an upgrading member is leaving still bills them, so checkout
 * can say that billing stops, without a refund, once the new plan is paid.
 */
export function upgradeEndsRecurringBilling(
  plans: ReadonlyArray<{ id: string; type: string }>,
  upgradeFromPlanId: string | null,
): boolean {
  if (!upgradeFromPlanId) return false;
  const current = plans.find((plan) => plan.id === upgradeFromPlanId);
  return current?.type === "subscription" || current?.type === "emi";
}

/**
 * What an upgrading member stops getting: the titles of the products their
 * plan includes and the new one doesn't, `"all"` when their plan includes
 * every product, or null when nothing is lost.
 */
export function productsLostByUpgrade(
  plans: ReadonlyArray<{
    id: string;
    includesAllProducts?: boolean | null;
    includedProductSummaries?: ReadonlyArray<{ id: string; title: string }> | null;
  }>,
  upgradeFromPlanId: string | null,
  toPlanId: string | null | undefined,
): "all" | string[] | null {
  const from = plans.find((plan) => plan.id === upgradeFromPlanId);
  const to = plans.find((plan) => plan.id === toPlanId);
  if (!from || !to || from.id === to.id || to.includesAllProducts) return null;
  if (from.includesAllProducts) return "all";
  const kept = new Set((to.includedProductSummaries ?? []).map((product) => product.id));
  const lost = (from.includedProductSummaries ?? []).filter(
    (product) => !kept.has(product.id),
  );
  return lost.length ? lost.map((product) => product.title) : null;
}
