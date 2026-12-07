import { describe, expect, it } from "bun:test";
import { formatCatalogPrice } from "./public-catalog-card";

describe("formatCatalogPrice", () => {
  it("shows the price of an offer on sale", () => {
    expect(formatCatalogPrice(300000, "INR")).toContain("3,000");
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
