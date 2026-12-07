import { purchasablePlans } from "./payment-readiness.js";
import { amountMinorForPlan } from "./storefront.js";

type CatalogPlan = Parameters<typeof amountMinorForPlan>[0] & { entityId: string };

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
): Map<string, number> {
  const prices = new Map<string, number>();
  for (const plan of purchasablePlans(plans, acceptsPayments)) {
    if (!prices.has(plan.entityId)) {
      prices.set(plan.entityId, amountMinorForPlan(plan, currency));
    }
  }
  return prices;
}
