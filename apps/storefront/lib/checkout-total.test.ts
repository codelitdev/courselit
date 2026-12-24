import { describe, expect, it } from "bun:test";
import { type CheckoutCharge, checkoutTotal } from "./checkout-total";
import { ENGLISH_PRICE_TEXT } from "./price";

const text = { ...ENGLISH_PRICE_TEXT, locale: "en" };
const monthly: CheckoutCharge = {
  type: "subscription",
  amountMinor: 900,
  currency: "USD",
  billingInterval: "month",
  installmentCount: null,
  laterAmountMinor: null,
  hasAddOn: false,
};

describe("checkoutTotal", () => {
  it("says how often a subscription is charged", () => {
    expect(checkoutTotal(monthly, text)).toEqual({
      total: "$9.00 / month",
      terms: null,
    });
    expect(checkoutTotal({ ...monthly, billingInterval: "year" }, text)).toEqual({
      total: "$9.00 / year",
      terms: null,
    });
  });

  it("shows one installment, with the number of payments under it", () => {
    const emi = { ...monthly, type: "emi", installmentCount: 3 };
    expect(checkoutTotal(emi, text)).toEqual({ total: "$9.00", terms: "$9.00 × 3" });
  });

  it("leaves one-time and free plans as they are", () => {
    const onetime = { ...monthly, type: "onetime", billingInterval: null };
    expect(checkoutTotal(onetime, text)).toEqual({ total: "$9.00", terms: null });
    for (const type of ["free", "subscription", "emi"]) {
      expect(checkoutTotal({ ...monthly, type, amountMinor: 0 }, text)).toEqual({
        total: "Free",
        terms: null,
      });
    }
  });

  it("does not call an amount monthly that is only charged once", () => {
    expect(checkoutTotal({ ...monthly, hasAddOn: true }, text).total).toBe("$9.00");
    expect(checkoutTotal({ ...monthly, laterAmountMinor: 1800 }, text).total).toBe(
      "$9.00",
    );
  });
});
