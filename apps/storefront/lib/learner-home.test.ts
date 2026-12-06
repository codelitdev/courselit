import { describe, expect, it } from "bun:test";
import { learnerHomeView } from "./learner-home";

describe("learnerHomeView", () => {
  it("shows products when the learner has no spaces", () => {
    expect(learnerHomeView([])).toBe("products");
  });

  it("shows products when the only spaces are course discussions", () => {
    expect(learnerHomeView([{ productId: "prd_1" }, { productId: "prd_2" }])).toBe(
      "products",
    );
  });

  it("shows the feed when the learner can open a community space", () => {
    expect(learnerHomeView([{ productId: "prd_1" }, { productId: null }])).toBe("feed");
    expect(learnerHomeView([{}])).toBe("feed");
  });
});
