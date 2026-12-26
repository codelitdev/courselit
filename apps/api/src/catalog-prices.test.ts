import { describe, expect, it } from "bun:test";
import { catalogPrices } from "./catalog-prices.js";

const plan = (entityId: string, kind: "free" | "one_time", amountMinor: number) => ({
  entityId,
  kind,
  amountMinor,
  oneTimeAmount: null,
  emiAmount: null,
  emiTotalInstallments: null,
  subscriptionMonthlyAmount: null,
  subscriptionYearlyAmount: null,
  billingInterval: null,
  installmentCount: null,
});

describe("catalogPrices", () => {
  it("prices a paid plan when the school takes payments", () => {
    const prices = catalogPrices([plan("prd_1", "one_time", 300000)], true, "INR");
    expect(prices.get("prd_1")?.priceMinor).toBe(300000);
  });

  it("leaves out a product whose only plans are paid while payments are off", () => {
    const prices = catalogPrices([plan("prd_1", "one_time", 300000)], false, "INR");
    expect(prices.has("prd_1")).toBe(false);
  });

  it("falls back to the free plan when the paid default can't be bought", () => {
    const prices = catalogPrices(
      [plan("prd_1", "one_time", 2500), plan("prd_1", "free", 0)],
      false,
      "USD",
    );
    expect(prices.get("prd_1")?.priceMinor).toBe(0);
  });

  it("keeps the first plan listed (the default) when several can be bought", () => {
    const prices = catalogPrices(
      [plan("prd_1", "one_time", 2500), plan("prd_1", "free", 0)],
      true,
      "USD",
    );
    expect(prices.get("prd_1")?.priceMinor).toBe(2500);
  });

  it("says how the plan is billed", () => {
    const billed = (overrides: Partial<Parameters<typeof catalogPrices>[0][number]>) =>
      catalogPrices(
        [{ ...plan("prd_1", "one_time", 700), ...overrides }],
        true,
        "USD",
      ).get("prd_1");
    expect(billed({})).toEqual({
      priceMinor: 700,
      planType: "onetime",
      billingInterval: null,
      installmentCount: null,
    });
    expect(billed({ kind: "subscription", billingInterval: "year" })).toEqual({
      priceMinor: 700,
      planType: "subscription",
      billingInterval: "year",
      installmentCount: null,
    });
    expect(
      billed({ kind: "installment", billingInterval: "month", installmentCount: 3 }),
    ).toEqual({
      priceMinor: 700,
      planType: "emi",
      billingInterval: "month",
      installmentCount: 3,
    });
  });

  it("has no entry for a product without plans", () => {
    expect(catalogPrices([], true, "USD").size).toBe(0);
  });
});
