/**
 * Prices as learners see them across the storefront. Anything that costs
 * nothing reads "Free", never "$0.00".
 *
 * Pass `text` (from `usePriceText()` in client components, or
 * `priceTextFor(translator)` on the server) to format in the school's
 * language; without it the words are English and the number format is the
 * runtime's.
 */

import { formatMoney } from "@courselit/api-contract/money";

/** The words and number format of prices, in one language. */
export type PriceText = {
  /** BCP 47 locale for the number format. */
  locale?: string;
  free: string;
  perMonth: (price: string) => string;
  perYear: (price: string) => string;
  installments: (price: string, count: number) => string;
  /** A subscription with a free trial: "Free for 7 days, then $29 / month". */
  freeTrial: (price: string, days: number) => string;
};

export const ENGLISH_PRICE_TEXT: PriceText = {
  free: "Free",
  perMonth: (price) => `${price} / month`,
  perYear: (price) => `${price} / year`,
  installments: (price, count) => `${price} × ${count}`,
  freeTrial: (price, days) =>
    `Free for ${days} ${days === 1 ? "day" : "days"}, then ${price}`,
};

type CommonTranslate = (
  key:
    | "common.free"
    | "common.pricePerMonth"
    | "common.pricePerYear"
    | "common.priceInstallments"
    | "common.priceFreeTrial",
  values?: Record<string, string | number>,
) => string;

/** Price text from a translator over all messages (server or client). */
export function priceTextFor(locale: string, t: CommonTranslate): PriceText {
  return {
    locale,
    free: t("common.free"),
    perMonth: (price) => t("common.pricePerMonth", { price }),
    perYear: (price) => t("common.pricePerYear", { price }),
    installments: (price, count) => t("common.priceInstallments", { price, count }),
    freeTrial: (price, days) => t("common.priceFreeTrial", { price, days }),
  };
}

export function formatPrice(
  amountMinor: number,
  currency: string,
  {
    wholeAmounts = false,
    text = ENGLISH_PRICE_TEXT,
  }: { wholeAmounts?: boolean; text?: PriceText } = {},
): string {
  if (amountMinor === 0) return text.free;
  // `wholeAmounts` drops ".00" where a compact price reads better ("$20", not
  // "$20.00"), but keeps the cents of "$20.50".
  return formatMoney(amountMinor, currency, { compact: wholeAmounts, locale: text.locale });
}

export type PricedPlan = {
  amountMinor: number;
  currency: string;
  /** Checkout and catalogue plans say `type`, course plans say `kind`. */
  type?: string;
  kind?: string;
  billingInterval?: string | null;
  installmentCount?: number | null;
  /**
   * Subscription plans: the free trial the storefront offers, in days. Null
   * or absent for none.
   */
  trialDays?: number | null;
};

/** Whether a plan costs the learner nothing. */
export function isFreePlan(plan: PricedPlan): boolean {
  return plan.type === "free" || plan.kind === "free" || plan.amountMinor === 0;
}

/**
 * A plan's price with its billing terms: "$20 / month", "$50 × 3" or "Free".
 * A subscription with a free trial leads with it: "Free for 7 days, then
 * $20 / month".
 */
export function formatPlanPrice(
  plan: PricedPlan,
  options: { wholeAmounts?: boolean; text?: PriceText } = {},
): string {
  const text = options.text ?? ENGLISH_PRICE_TEXT;
  if (isFreePlan(plan)) return text.free;
  const price = formatPrice(plan.amountMinor, plan.currency, options);
  const kind = plan.type ?? plan.kind;
  if (kind === "subscription") {
    const terms =
      plan.billingInterval === "month"
        ? text.perMonth(price)
        : plan.billingInterval === "year"
          ? text.perYear(price)
          : price;
    return plan.trialDays && plan.trialDays > 0 ? text.freeTrial(terms, plan.trialDays) : terms;
  }
  if ((kind === "emi" || kind === "installment") && plan.installmentCount) {
    return text.installments(price, plan.installmentCount);
  }
  return price;
}
