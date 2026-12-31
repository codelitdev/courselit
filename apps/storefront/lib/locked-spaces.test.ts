import { describe, expect, it } from "bun:test";
import {
  communityCheckoutAccess,
  sidebarCommunitySpaces,
  upgradeCheckoutPlans,
  productsLostByUpgrade,
  upgradeEndsRecurringBilling,
  upgradePlansFor,
} from "./locked-spaces";

describe("sidebarCommunitySpaces", () => {
  it("lists open and locked community spaces together in the school's order", () => {
    const spaces = sidebarCommunitySpaces(
      [
        { id: "general", name: "General", position: 1, productId: null },
        { id: "course", name: "Course", position: 0, productId: "prd_1" },
        { id: "wins", name: "Wins", position: 3, productId: null },
      ],
      [{ id: "pro", name: "Pro lounge", position: 2 }],
    );
    expect(spaces.map((space) => [space.id, space.locked])).toEqual([
      ["general", false],
      ["pro", true],
      ["wins", false],
    ]);
  });
});

describe("upgradePlansFor", () => {
  it("keeps only the plans that open the space, in the community's order", () => {
    const plans = [{ id: "free" }, { id: "pro" }, { id: "vip" }];
    expect(upgradePlansFor(plans, ["vip", "pro", "archived"])).toEqual([
      { id: "pro" },
      { id: "vip" },
    ]);
  });
});

describe("communityCheckoutAccess", () => {
  const member = { status: "active", paymentPlanId: "free" };

  it("lets an active member upgrade to another paid plan", () => {
    expect(communityCheckoutAccess({ membership: member, planId: "pro", planIsFree: false }))
      .toEqual({ status: null, upgradeFromPlanId: "free" });
  });

  it("treats the member's own plan, or a free one, as already theirs", () => {
    expect(communityCheckoutAccess({ membership: member, planId: "free", planIsFree: true }))
      .toEqual({ status: "active", upgradeFromPlanId: null });
    expect(communityCheckoutAccess({ membership: member, planId: "free2", planIsFree: true }))
      .toEqual({ status: "active", upgradeFromPlanId: null });
  });

  it("keeps requests, rejections and non-members as before", () => {
    expect(
      communityCheckoutAccess({
        membership: { status: "pending", paymentPlanId: "free" },
        planId: "pro",
        planIsFree: false,
      }),
    ).toEqual({ status: "pending", upgradeFromPlanId: null });
    expect(
      communityCheckoutAccess({
        membership: { status: "rejected" },
        planId: "pro",
        planIsFree: false,
      }),
    ).toEqual({ status: "rejected", upgradeFromPlanId: null });
    expect(communityCheckoutAccess({ membership: null, planId: "pro", planIsFree: false }))
      .toEqual({ status: null, upgradeFromPlanId: null });
  });
});

describe("upgradeCheckoutPlans", () => {
  const plans = [
    { id: "free", type: "free", amountMinor: 0 },
    { id: "pro", type: "onetime", amountMinor: 5000 },
    { id: "vip", type: "subscription", amountMinor: 1000 },
  ];

  it("offers an upgrading member the paid plans other than their own", () => {
    expect(upgradeCheckoutPlans(plans, "free").map((plan) => plan.id)).toEqual(["pro", "vip"]);
    expect(upgradeCheckoutPlans(plans, "pro").map((plan) => plan.id)).toEqual(["vip"]);
  });

  it("offers everyone else every plan", () => {
    expect(upgradeCheckoutPlans(plans, null)).toHaveLength(3);
  });
});

describe("upgradeEndsRecurringBilling", () => {
  const plans = [
    { id: "pro", type: "onetime" },
    { id: "monthly", type: "subscription" },
    { id: "split", type: "emi" },
  ];

  it("says when the plan an upgrading member leaves still bills them", () => {
    expect(upgradeEndsRecurringBilling(plans, "monthly")).toBe(true);
    expect(upgradeEndsRecurringBilling(plans, "split")).toBe(true);
  });

  it("stays quiet for one-time and unknown plans, and for joins", () => {
    expect(upgradeEndsRecurringBilling(plans, "pro")).toBe(false);
    expect(upgradeEndsRecurringBilling(plans, "archived")).toBe(false);
    expect(upgradeEndsRecurringBilling(plans, null)).toBe(false);
  });
});

describe("productsLostByUpgrade", () => {
  const a = { id: "prd_a", title: "Course A" };
  const b = { id: "prd_b", title: "Course B" };
  const plans = [
    { id: "free", includedProductSummaries: [a, b] },
    { id: "pro", includedProductSummaries: [b] },
    { id: "vip", includesAllProducts: true, includedProductSummaries: [] },
    { id: "both", includedProductSummaries: [b, a] },
  ];

  it("names the products the new plan leaves out", () => {
    expect(productsLostByUpgrade(plans, "free", "pro")).toEqual(["Course A"]);
    expect(productsLostByUpgrade(plans, "vip", "pro")).toBe("all");
  });

  it("stays quiet when nothing is lost, for joins, and for other products' plans", () => {
    expect(productsLostByUpgrade(plans, "free", "both")).toBeNull();
    expect(productsLostByUpgrade(plans, "free", "vip")).toBeNull();
    expect(productsLostByUpgrade(plans, null, "pro")).toBeNull();
    expect(productsLostByUpgrade(plans, "archived", "pro")).toBeNull();
    expect(productsLostByUpgrade(plans, "free", "product-plan")).toBeNull();
  });
});
