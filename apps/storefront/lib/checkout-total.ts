import {
  formatPlanPrice,
  formatPrice,
  type PricedPlan,
  type PriceText,
} from "@/lib/price";

/** What the checkout charges now, with the billing terms of its plan. */
export type CheckoutCharge = PricedPlan & {
  /** The later payments when a discount code runs out; null when all are equal. */
  laterAmountMinor: number | null;
  /** A one-time add-on is part of the amount. */
  hasAddOn: boolean;
};

/**
 * The order summary's total, and the billing terms to show under it. The
 * total of a subscription says how often it is charged ("$9.00 / month"). An
 * installment plan's total is one payment, so its terms ("$50.00 × 3") go
 * below. An amount that isn't the same every time (an add-on, or a discount
 * code that runs out) is a plain amount: other lines of the summary explain it.
 */
export function checkoutTotal(
  charge: CheckoutCharge,
  text: PriceText,
): { total: string; terms: string | null } {
  const plain = formatPrice(charge.amountMinor, charge.currency, { text });
  if (charge.hasAddOn || charge.laterAmountMinor !== null) {
    return { total: plain, terms: null };
  }
  const withTerms = formatPlanPrice({ ...charge, trialDays: null }, { text });
  if (charge.type !== "emi") return { total: withTerms, terms: null };
  return { total: plain, terms: withTerms === plain ? null : withTerms };
}
