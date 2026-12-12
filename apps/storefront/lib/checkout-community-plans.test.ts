import { describe, expect, it } from "bun:test";
import {
  checkoutSessionTarget,
  productCheckoutPlans,
} from "@/lib/checkout-community-plans";

const own = [{ id: "p1" }, { id: "p2" }];

describe("productCheckoutPlans (#1083)", () => {
  it("adds the community plans that include the product after its own", () => {
    const result = productCheckoutPlans("prd_a", own, [
      { id: "c-all", includesAllProducts: true },
      { id: "c-listed", includedProducts: ["prd_a"] },
      { id: "c-other", includedProducts: ["prd_b"] },
      { id: "c-none" },
    ]);
    expect(result.plans.map((plan) => plan.id)).toEqual([
      "p1",
      "p2",
      "c-all",
      "c-listed",
    ]);
    expect(result.communityPlanIds).toEqual(["c-all", "c-listed"]);
  });

  it("lists only the product's plans when no community plan includes it", () => {
    const result = productCheckoutPlans("prd_a", own, [
      { id: "c-other", includedProducts: ["prd_b"] },
    ]);
    expect(result.plans).toEqual(own);
    expect(result.communityPlanIds).toEqual([]);
  });

  it("doesn't repeat a plan already listed", () => {
    const result = productCheckoutPlans("prd_a", own, [
      { id: "p1", includesAllProducts: true },
    ]);
    expect(result.plans).toEqual(own);
    expect(result.communityPlanIds).toEqual([]);
  });
});

describe("checkoutSessionTarget", () => {
  const product = { resourceType: "product" as const, resourceId: "prd_a" };
  const offer = { communityId: "com_1", planIds: ["c-all"] };

  it("buys the product with one of its own plans", () => {
    expect(checkoutSessionTarget(product, "p1", offer)).toEqual({ productId: "prd_a" });
    expect(checkoutSessionTarget(product, "p1", null)).toEqual({ productId: "prd_a" });
  });

  it("switches to the community for a community plan offered with the product", () => {
    expect(checkoutSessionTarget(product, "c-all", offer)).toEqual({
      communityId: "com_1",
    });
  });

  it("stays on the community at a community's checkout", () => {
    expect(
      checkoutSessionTarget(
        { resourceType: "community", resourceId: "com_1" },
        "x",
        offer,
      ),
    ).toEqual({ communityId: "com_1" });
  });
});
