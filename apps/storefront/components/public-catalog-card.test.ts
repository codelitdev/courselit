import { describe, expect, it } from "bun:test";
import { formatCatalogPrice } from "./public-catalog-card";

describe("formatCatalogPrice", () => {
  it("shows the price of an offer on sale", () => {
    expect(formatCatalogPrice(300000, "INR")).toContain("3,000");
  });

  it("says how the price is billed, like the sales page", () => {
    const price = (billing: Parameters<typeof formatCatalogPrice>[2]) =>
      formatCatalogPrice(700, "USD", billing);
    expect(
      price({ billing: { planType: "subscription", billingInterval: "month" } }),
    ).toBe("$7.00 / month");
    expect(
      price({ billing: { planType: "subscription", billingInterval: "year" } }),
    ).toBe("$7.00 / year");
    expect(price({ billing: { planType: "emi", installmentCount: 3 } })).toBe("$7.00 × 3");
    expect(price({ billing: { planType: "onetime" } })).toBe("$7.00");
    expect(price({ billing: { planType: null } })).toBe("$7.00");
  });

  it("reads no price as free access", () => {
    expect(formatCatalogPrice(null, "USD", { freeAccess: "Free access" })).toBe(
      "Free access",
    );
  });

  it("says not on sale instead of a price when nothing can be bought", () => {
    expect(
      formatCatalogPrice(300000, "INR", {
        onSale: false,
        notOnSale: "Not on sale yet",
      }),
    ).toBe("Not on sale yet");
    expect(formatCatalogPrice(null, "USD", { onSale: false })).toBe("Not on sale yet");
  });
});
