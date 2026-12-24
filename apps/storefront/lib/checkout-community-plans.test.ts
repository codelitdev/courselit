import { describe, expect, it } from "bun:test";
import {
  checkoutSessionTarget,
  productCheckoutPlans,
  visibleCheckoutPlans,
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
  const product = {
    resourceType: "product" as const,
    resourceId: "prd_a",
    planId: "p1",
  };
  const community = {
    resourceType: "community" as const,
    resourceId: "com_1",
    planId: "c-all",
  };
  const offer = { communityId: "com_1", planIds: ["c-all"] };

  it("buys the product with one of its own plans", () => {
    const target = { productId: "prd_a" };
    expect(checkoutSessionTarget(product, "p1", offer, "prd_a")).toEqual(target);
    expect(checkoutSessionTarget(product, "p2", null, "prd_a")).toEqual(target);
  });

  it("switches to the community for a community plan offered with the product", () => {
    expect(checkoutSessionTarget(product, "c-all", offer, "prd_a")).toEqual({
      communityId: "com_1",
    });
  });

  it("goes back to the product the checkout began at (#1285)", () => {
    expect(checkoutSessionTarget(community, "p1", offer, "prd_a")).toEqual({
      productId: "prd_a",
    });
  });

  it("stays on the community at a community's checkout", () => {
    expect(checkoutSessionTarget(community, "x", null, null)).toEqual({
      communityId: "com_1",
    });
  });

  it("keeps the session's own plan with its resource when the offer didn't load", () => {
    expect(checkoutSessionTarget(community, "c-all", null, "prd_a")).toEqual({
      communityId: "com_1",
    });
  });
});

describe("visibleCheckoutPlans", () => {
  const free = { id: "p-free", type: "free", amountMinor: 0 };
  const basic = { id: "c-basic", type: "subscription", amountMinor: 500 };
  const club = { id: "c-club", type: "subscription", amountMinor: 900 };
  const offer = { communityId: "com_1", planIds: ["c-basic", "c-club"] };

  it("shows everything to someone who isn't upgrading", () => {
    expect(visibleCheckoutPlans([free, basic, club], offer, null)).toEqual([
      free,
      basic,
      club,
    ]);
  });

  it("drops only the member's own community plan at a product's checkout", () => {
    expect(visibleCheckoutPlans([free, basic, club], offer, "c-basic")).toEqual([
      free,
      club,
    ]);
  });

  it("offers other paid plans at the community's own checkout", () => {
    expect(visibleCheckoutPlans([free, basic, club], null, "c-basic")).toEqual([club]);
  });
});
