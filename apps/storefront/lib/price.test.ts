import { describe, expect, it } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { formatPlanPrice, formatPrice, isFreePlan, priceTextFor } from "./price";

const usd = (amountMinor: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
  }).format(amountMinor / 100);

describe("formatPrice", () => {
  it("says Free for a zero price", () => {
    expect(formatPrice(0, "USD")).toBe("Free");
    expect(formatPrice(0, "USD", { wholeAmounts: true })).toBe("Free");
  });

  it("formats other prices in their currency", () => {
    expect(formatPrice(2000, "USD")).toBe(usd(2000));
    expect(formatPrice(2000, "USD", { wholeAmounts: true })).not.toContain(".00");
    // A compact price keeps its cents: $20.50, never $20.5.
    expect(formatPrice(2050, "USD", { wholeAmounts: true })).toContain("20.50");
  });

  it("uses each currency's own minor unit", () => {
    // Yen have no decimals, so 1500 is ¥1,500 rather than ¥15.00.
    expect(formatPrice(1500, "JPY")).toContain("1,500");
    expect(formatPrice(1500, "JPY")).not.toContain(".");
    // Dinar have three decimals.
    expect(formatPrice(12500, "KWD")).toContain("12.500");
  });
});

describe("formatPlanPrice", () => {
  it("says Free for free plans, whatever their amount field says", () => {
    expect(formatPlanPrice({ type: "free", amountMinor: 0, currency: "USD" })).toBe(
      "Free",
    );
    expect(formatPlanPrice({ type: "onetime", amountMinor: 0, currency: "USD" })).toBe(
      "Free",
    );
    expect(formatPlanPrice({ kind: "free", amountMinor: 500, currency: "USD" })).toBe(
      "Free",
    );
  });

  it("adds billing terms to paid plans", () => {
    expect(
      formatPlanPrice({
        type: "subscription",
        amountMinor: 1000,
        currency: "USD",
        billingInterval: "month",
      }),
    ).toBe(`${usd(1000)} / month`);
    expect(
      formatPlanPrice({
        type: "emi",
        amountMinor: 1000,
        currency: "USD",
        installmentCount: 3,
      }),
    ).toBe(`${usd(1000)} × 3`);
    expect(
      formatPlanPrice({
        kind: "installment",
        amountMinor: 1000,
        currency: "USD",
        installmentCount: 3,
      }),
    ).toBe(`${usd(1000)} × 3`);
  });
});

describe("isFreePlan", () => {
  it("treats free-type and zero-amount plans as free", () => {
    expect(isFreePlan({ type: "free", amountMinor: 0, currency: "USD" })).toBe(true);
    expect(isFreePlan({ type: "onetime", amountMinor: 0, currency: "USD" })).toBe(true);
    expect(isFreePlan({ type: "onetime", amountMinor: 100, currency: "USD" })).toBe(
      false,
    );
  });
});

describe("translated prices", () => {
  const { locale, t } = createLearnerTranslator("de");
  const text = priceTextFor(locale, t);

  it("uses the language's words and number format", () => {
    expect(formatPrice(0, "EUR", { text })).toBe("Kostenlos");
    expect(formatPrice(123450, "EUR", { text })).toBe("1.234,50 €");
    expect(
      formatPlanPrice(
        { type: "subscription", amountMinor: 2000, currency: "EUR", billingInterval: "month" },
        { text },
      ),
    ).toBe("20,00 € / Monat");
    expect(
      formatPlanPrice(
        { type: "emi", amountMinor: 5000, currency: "EUR", installmentCount: 3 },
        { text },
      ),
    ).toBe("50,00 € × 3");
  });
});
