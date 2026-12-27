/** How a community plan picks the products that come with it. */
export type IncludedProductsMode = "all" | "selected";

type PlanIncludes = { includesAllProducts?: boolean; includedProducts: string[] };

export function includedProductsMode(plan: PlanIncludes | null): IncludedProductsMode {
  return plan?.includesAllProducts ? "all" : "selected";
}

/** What the dialog sends for the plan's included products. */
export function includedProductsBody(mode: IncludedProductsMode, selected: string[]) {
  return mode === "all"
    ? { includesAllProducts: true, includedProducts: [] }
    : { includesAllProducts: false, includedProducts: [...new Set(selected)] };
}

/** Adds the product to the selection, or takes it out when already there. */
export function toggleIncludedProduct(selected: string[], productId: string): string[] {
  return selected.includes(productId)
    ? selected.filter((id) => id !== productId)
    : [...selected, productId];
}

/** The plan list's note on what a plan includes, or null when nothing. */
export function includedProductsSummary(plan: PlanIncludes): string | null {
  if (plan.includesAllProducts) return "All products";
  const count = plan.includedProducts.length;
  if (count === 0) return null;
  return `${count} ${count === 1 ? "product" : "products"}`;
}

/** The dropdown's caption for the current selection. */
export function selectionLabel(
  selected: string[],
  products: Array<{ id: string; title: string }>,
): string {
  if (selected.length === 0) return "Choose products";
  if (selected.length === 1) {
    return products.find((product) => product.id === selected[0])?.title ?? "1 product";
  }
  return `${selected.length} products`;
}

type UpgradePlan = PlanIncludes & {
  id: string;
  name: string;
  kind: string;
  amountMinor: number;
  billingInterval?: "month" | "year" | null;
};

/** Whether moving from one plan to the other is a step up: off a free plan,
 * or to a dearer plan that bills the same way. */
function isUpgrade(from: UpgradePlan, to: UpgradePlan): boolean {
  if (to.kind === "free") return false;
  if (from.kind === "free") return true;
  return (
    from.kind === to.kind &&
    (from.billingInterval ?? null) === (to.billingInterval ?? null) &&
    from.amountMinor < to.amountMinor
  );
}

/**
 * A warning for a community plan that leaves out products a cheaper plan
 * includes: members who move up to it lose them. Null when nothing is lost.
 */
export function upgradeLossWarning(plan: UpgradePlan, plans: UpgradePlan[]): string | null {
  if (plan.includesAllProducts) return null;
  const included = new Set(plan.includedProducts);
  const losing = plans.filter(
    (from) =>
      from.id !== plan.id &&
      isUpgrade(from, plan) &&
      (from.includesAllProducts || from.includedProducts.some((id) => !included.has(id))),
  );
  if (losing.length === 0) return null;
  const names = new Intl.ListFormat("en-US", { type: "disjunction" }).format(
    losing.map((from) => `“${from.name}”`),
  );
  return `Members who move here from ${names} lose the products this plan doesn't include.`;
}
