import { describe, expect, it } from "bun:test";
import { minimumChargeMinor } from "./payment-minimums.js";

describe("minimumChargeMinor", () => {
  it("gives each provider's minimum in the currency's minor unit", () => {
    expect(minimumChargeMinor("stripe", "USD")).toBe(50);
    expect(minimumChargeMinor("stripe", "gbp")).toBe(30);
    expect(minimumChargeMinor("stripe", "JPY")).toBe(50);
    expect(minimumChargeMinor("razorpay", "INR")).toBe(100);
  });

  it("doesn't know a minimum for other currencies and providers", () => {
    expect(minimumChargeMinor("stripe", "KWD")).toBeNull();
    expect(minimumChargeMinor("razorpay", "USD")).toBeNull();
    expect(minimumChargeMinor("free", "USD")).toBeNull();
  });
});
