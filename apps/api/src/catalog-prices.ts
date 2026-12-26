import { purchasablePlans } from "./payment-readiness.js";
import { amountMinorForPlan, type SourcePlanType, sourceTypeForKind } from "./storefront.js";

type CatalogPlan = Parameters<typeof amountMinorForPlan>[0] & { entityId: string };

/** One payment of a plan, and how it is billed. */
export type CatalogPrice = {
  priceMinor: number;
  planType: SourcePlanType;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
};

/**
 * The price a catalog card shows for each listed product or community: what
 * checkout charges for the first plan a visitor can actually buy, in the
 * order the plans are given (default first). Paid plans don't count while
 * the school takes no payments, the same rule as the sales page. An entity
 * missing from the map has no plan on sale, so its sales page says "Not on
 * sale yet" and its card must not show a price.
 */
export function catalogPrices(
  plans: readonly CatalogPlan[],
  acceptsPayments: boolean,
  currency: string,
): Map<string, CatalogPrice> {
  const prices = new Map<string, CatalogPrice>();
  for (const plan of purchasablePlans(plans, acceptsPayments)) {
    if (!prices.has(plan.entityId)) {
      const recurring = plan.kind === "subscription" || plan.kind === "installment";
      prices.set(plan.entityId, {
        priceMinor: amountMinorForPlan(plan, currency),
        planType: sourceTypeForKind(plan.kind),
        billingInterval: recurring ? plan.billingInterval : null,
        installmentCount: plan.kind === "installment" ? plan.installmentCount : null,
      });
    }
  }
  return prices;
}
