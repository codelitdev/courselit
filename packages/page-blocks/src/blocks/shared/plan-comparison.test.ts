import { describe, expect, it } from "bun:test";
import { planUnlocks, yearlySaving, yearlySavings } from "./plan-comparison";
import type { CourseLitPlan } from "./types";

const plan = (overrides: Partial<CourseLitPlan>): CourseLitPlan => ({
  id: "pln_1",
  name: "Plan",
  type: "subscription",
  currency: "USD",
  amountMinor: 0,
  ...overrides,
});

const monthly = (id: string, amountMinor: number, overrides: Partial<CourseLitPlan> = {}) =>
  plan({ id, amountMinor, billingInterval: "month", ...overrides });
const yearly = (id: string, amountMinor: number, overrides: Partial<CourseLitPlan> = {}) =>
  plan({ id, amountMinor, billingInterval: "year", ...overrides });

describe("yearly saving", () => {
  it("compares the yearly price with twelve monthly payments", () => {
    // $10 a month is $120 a year; $100 a year saves $20, about 17%.
    expect(yearlySaving(1000, 10000)).toEqual({ amountMinor: 2000, percent: 17 });
    expect(yearlySaving(1500, 14400)).toEqual({ amountMinor: 3600, percent: 20 });
  });

  it("has no saving when yearly costs as much or more", () => {
    expect(yearlySaving(1000, 12000)).toBeNull();
    expect(yearlySaving(1000, 13000)).toBeNull();
  });

  it("has no saving below 1%", () => {
    expect(yearlySaving(100000, 1199000)).toBeNull();
  });

  it("ignores free or missing prices", () => {
    expect(yearlySaving(0, 10000)).toBeNull();
    expect(yearlySaving(1000, 0)).toBeNull();
  });
});

describe("yearly savings of a plan list", () => {
  it("pairs a yearly plan with the monthly plan that gives the same access", () => {
    const savings = yearlySavings([
      monthly("basic-month", 500),
      monthly("pro-month", 1000, { includesAllProducts: true }),
      yearly("pro-year", 10000, { includesAllProducts: true }),
    ]);
    expect([...savings.entries()]).toEqual([
      ["pro-year", { amountMinor: 2000, percent: 17 }],
    ]);
  });

  it("matches access by products and spaces, in any order", () => {
    const access = {
      includedProductSummaries: [
        { id: "prd_a", title: "A" },
        { id: "prd_b", title: "B" },
      ],
      unlockedSpaces: [{ id: "spc_1", name: "Wins" }],
    };
    const savings = yearlySavings([
      monthly("month", 1000, access),
      yearly("year", 9000, {
        ...access,
        includedProductSummaries: [...access.includedProductSummaries].reverse(),
      }),
      yearly("year-more-spaces", 9000, {
        ...access,
        unlockedSpaces: [...access.unlockedSpaces, { id: "spc_2", name: "VIP" }],
      }),
    ]);
    expect(savings.get("year")).toEqual({ amountMinor: 3000, percent: 25 });
    expect(savings.has("year-more-spaces")).toBe(false);
  });

  it("shows no saving when it isn't clear which monthly plan to compare with", () => {
    const savings = yearlySavings([
      monthly("a", 1000),
      monthly("b", 1200),
      yearly("year", 10000),
    ]);
    expect(savings.size).toBe(0);
  });

  it("leaves out monthly, one-time and installment plans", () => {
    const savings = yearlySavings([
      monthly("month", 1000),
      plan({ id: "once", type: "onetime", amountMinor: 5000 }),
      plan({ id: "emi", type: "emi", amountMinor: 1000, billingInterval: "month" }),
    ]);
    expect(savings.size).toBe(0);
  });
});

describe("plan unlocks", () => {
  it("lists products first, then spaces", () => {
    expect(
      planUnlocks(
        plan({
          includedProductSummaries: [{ id: "prd_a", title: "Course A" }],
          unlockedSpaces: [{ id: "spc_1", name: "Wins" }],
        }),
      ),
    ).toEqual([
      { kind: "product", id: "prd_a", name: "Course A" },
      { kind: "space", id: "spc_1", name: "Wins" },
    ]);
  });

  it("names every product once for an all-products plan", () => {
    expect(
      planUnlocks(
        plan({
          includesAllProducts: true,
          includedProductSummaries: [{ id: "prd_a", title: "Course A" }],
        }),
      ),
    ).toEqual([{ kind: "all-products", id: "all-products" }]);
  });

  it("is empty for a plan that only gives community access", () => {
    expect(planUnlocks(plan({}))).toEqual([]);
  });
});
