import { describe, expect, it } from "bun:test";
import {
  includedProductsBody,
  includedProductsMode,
  includedProductsSummary,
  selectionLabel,
  toggleIncludedProduct,
  upgradeLossWarning,
} from "./included-products";

describe("included products of a community plan", () => {
  it("starts in the plan's mode, selected products for a new plan", () => {
    expect(includedProductsMode(null)).toBe("selected");
    expect(includedProductsMode({ includesAllProducts: true, includedProducts: [] })).toBe("all");
    expect(includedProductsMode({ includedProducts: ["prd_a"] })).toBe("selected");
  });

  it("sends no list for all products, and the de-duplicated selection otherwise", () => {
    expect(includedProductsBody("all", ["prd_a"])).toEqual({
      includesAllProducts: true,
      includedProducts: [],
    });
    expect(includedProductsBody("selected", ["prd_a", "prd_b", "prd_a"])).toEqual({
      includesAllProducts: false,
      includedProducts: ["prd_a", "prd_b"],
    });
    expect(includedProductsBody("selected", [])).toEqual({
      includesAllProducts: false,
      includedProducts: [],
    });
  });

  it("toggles a product in and out of the selection", () => {
    expect(toggleIncludedProduct([], "prd_a")).toEqual(["prd_a"]);
    expect(toggleIncludedProduct(["prd_a", "prd_b"], "prd_a")).toEqual(["prd_b"]);
  });

  it("summarises a plan for the plan list", () => {
    expect(includedProductsSummary({ includesAllProducts: true, includedProducts: [] })).toBe(
      "All products",
    );
    expect(includedProductsSummary({ includedProducts: ["prd_a"] })).toBe("1 product");
    expect(includedProductsSummary({ includedProducts: ["prd_a", "prd_b"] })).toBe(
      "2 products",
    );
    expect(includedProductsSummary({ includedProducts: [] })).toBeNull();
  });

  it("captions the dropdown", () => {
    const products = [
      { id: "prd_a", title: "Watercolor" },
      { id: "prd_b", title: "Ink" },
    ];
    expect(selectionLabel([], products)).toBe("Choose products");
    expect(selectionLabel(["prd_a"], products)).toBe("Watercolor");
    expect(selectionLabel(["prd_gone"], products)).toBe("1 product");
    expect(selectionLabel(["prd_a", "prd_b"], products)).toBe("2 products");
  });
});

describe("upgradeLossWarning", () => {
  const plan = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: id,
    kind: "subscription",
    amountMinor: 1000,
    billingInterval: "month" as const,
    includedProducts: [] as string[],
    ...over,
  });
  const free = plan("Free", { kind: "free", amountMinor: 0, billingInterval: null, includedProducts: ["prd_a"] });

  it("warns when a cheaper plan includes a product this one doesn't", () => {
    const pro = plan("Pro", { includedProducts: ["prd_b"] });
    const vip = plan("VIP", { amountMinor: 5000 });
    expect(upgradeLossWarning(pro, [free, pro, vip])).toBe(
      "Members who move here from “Free” lose the products this plan doesn't include.",
    );
    expect(upgradeLossWarning(vip, [free, pro, vip])).toContain("“Free” or “Pro”");
  });

  it("stays quiet when nothing is lost, or for a step down", () => {
    const pro = plan("Pro", { amountMinor: 5000, includedProducts: ["prd_a", "prd_b"] });
    const basic = plan("Basic", { includedProducts: ["prd_a"] });
    const all = plan("All", { includesAllProducts: true });
    expect(upgradeLossWarning(pro, [free, pro, basic])).toBeNull();
    expect(upgradeLossWarning(basic, [free, pro, basic])).toBeNull();
    expect(upgradeLossWarning(all, [free, all])).toBeNull();
    expect(upgradeLossWarning(free, [free, pro])).toBeNull();
  });
});
