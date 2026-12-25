import { describe, expect, it } from "bun:test";
import { planPriceErrorMessage } from "./plan-price";

describe("planPriceErrorMessage", () => {
  it("names the smallest price the provider charges", () => {
    expect(
      planPriceErrorMessage({
        reason: "amount_below_minimum",
        minimumAmountMinor: 50,
        currency: "USD",
      }),
    ).toContain("0.50");
  });

  it("still explains the refusal without the amount", () => {
    expect(planPriceErrorMessage({ reason: "amount_below_minimum" })).toContain(
      "smallest charge",
    );
  });

  it("leaves other refusals to the caller", () => {
    expect(planPriceErrorMessage({ reason: "invalid_plan_shape" })).toBeNull();
    expect(planPriceErrorMessage(null)).toBeNull();
  });
});
