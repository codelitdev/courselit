import { formatMoney } from "@courselit/api-contract/money";

/** Readable copy for a price the payment provider won't charge, or null. */
export function planPriceErrorMessage(
  details:
    | { reason?: unknown; minimumAmountMinor?: unknown; maximumAmountMinor?: unknown; currency?: unknown }
    | null
    | undefined,
): string | null {
  if (details?.reason === "amount_above_maximum") {
    const { maximumAmountMinor, currency } = details;
    if (typeof maximumAmountMinor !== "number" || typeof currency !== "string") {
      return "This price is too high to charge. Lower it.";
    }
    return `The highest price you can charge is ${formatMoney(maximumAmountMinor, currency)}. Lower the price.`;
  }
  if (details?.reason !== "amount_below_minimum") return null;
  const { minimumAmountMinor, currency } = details;
  if (typeof minimumAmountMinor !== "number" || typeof currency !== "string") {
    return "This price is below the smallest charge your payment provider accepts. Raise it, or make the plan free.";
  }
  return `Your payment provider can't charge less than ${formatMoney(minimumAmountMinor, currency)}. Raise the price, or make the plan free.`;
}
