/**
 * The highest amount a plan or a fixed discount may have, in the currency's
 * minor unit: twelve digits, as many as card networks take. Totals of many such
 * payments still fit in a JavaScript number, which holds every amount.
 */
export const MAX_AMOUNT_MINOR = 999_999_999_999;

/**
 * Lower limits Stripe documents, in CourseLit's minor unit
 * (https://docs.stripe.com/currencies#maximum-charge-amounts and
 * https://docs.stripe.com/api/payment_intents/create). Cards take twelve
 * digits, so a currency that isn't listed has no limit below ours; ISK and UGX
 * are sent to Stripe in hundredths, which leaves them two digits fewer.
 */
const STRIPE_MAXIMUM: Readonly<Record<string, number>> = {
  USD: 99_999_999,
  ISK: 9_999_999_999,
  UGX: 9_999_999_999,
};

/**
 * The most a Razorpay subscription plan may charge each time, in any currency
 * (https://razorpay.com/docs/api/payments/subscriptions/create-plan/). Its
 * limit for single payments is set per account, so it can't be checked here.
 */
const RAZORPAY_RECURRING_MAXIMUM = 4_294_967_295;

/**
 * The highest price a plan of this kind may have with a payment provider, in
 * the currency's minor unit.
 */
export function maximumPriceMinor(
  provider: string,
  currency: string,
  kind: string,
): number {
  if (provider === "stripe") {
    return STRIPE_MAXIMUM[currency.trim().toUpperCase()] ?? MAX_AMOUNT_MINOR;
  }
  if (provider === "razorpay" && (kind === "subscription" || kind === "installment")) {
    return RAZORPAY_RECURRING_MAXIMUM;
  }
  return MAX_AMOUNT_MINOR;
}
