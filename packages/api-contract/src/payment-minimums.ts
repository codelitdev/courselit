import { majorToMinor } from "./money.js";

/**
 * The smallest charge each payment provider accepts, in major units
 * (https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts).
 * A currency that isn't listed has no published minimum, so it isn't checked.
 * Stripe converts to the account's settlement currency, whose own minimum may
 * be a little higher; that can't be known before the charge.
 */
const MINIMUM_CHARGE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  stripe: {
    AED: 2,
    ARS: 0.5,
    AUD: 0.5,
    BRL: 0.5,
    CAD: 0.5,
    CHF: 0.5,
    COP: 0.5,
    CZK: 15,
    DKK: 2.5,
    EUR: 0.5,
    GBP: 0.3,
    HKD: 4,
    HUF: 175,
    IDR: 0.5,
    ILS: 0.5,
    INR: 0.5,
    JPY: 50,
    KRW: 50,
    MXN: 10,
    MYR: 2,
    NOK: 3,
    NZD: 0.5,
    PHP: 0.5,
    PLN: 2,
    RON: 2,
    RUB: 0.5,
    SEK: 3,
    SGD: 0.5,
    THB: 10,
    USD: 0.5,
    ZAR: 0.5,
  },
  razorpay: { INR: 1 },
};

/** The smallest charge in the currency's minor unit, or null when unknown. */
export function minimumChargeMinor(provider: string, currency: string): number | null {
  const code = currency.trim().toUpperCase();
  const minimum = MINIMUM_CHARGE[provider]?.[code];
  return minimum === undefined ? null : majorToMinor(minimum, code);
}
