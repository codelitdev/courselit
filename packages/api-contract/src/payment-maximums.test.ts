import { describe, expect, it } from "bun:test";
import { MAX_AMOUNT_MINOR, maximumPriceMinor } from "./payment-maximums.js";

describe("maximumPriceMinor", () => {
  it("keeps to the limits Stripe documents", () => {
    expect(maximumPriceMinor("stripe", "usd", "one_time")).toBe(99_999_999);
    expect(maximumPriceMinor("stripe", "USD", "subscription")).toBe(99_999_999);
    expect(maximumPriceMinor("stripe", "IDR", "one_time")).toBe(999_999_999_999);
    // Sent as hundredths, so twelve digits there are ten here.
    expect(maximumPriceMinor("stripe", "UGX", "one_time")).toBe(9_999_999_999);
  });

  it("limits Razorpay's recurring plans only", () => {
    expect(maximumPriceMinor("razorpay", "INR", "subscription")).toBe(4_294_967_295);
    expect(maximumPriceMinor("razorpay", "INR", "installment")).toBe(4_294_967_295);
    expect(maximumPriceMinor("razorpay", "INR", "one_time")).toBe(MAX_AMOUNT_MINOR);
  });

  it("uses the general limit for anything else", () => {
    expect(maximumPriceMinor("fake", "USD", "one_time")).toBe(MAX_AMOUNT_MINOR);
    expect(Number.isSafeInteger(MAX_AMOUNT_MINOR * 9_000)).toBe(true);
  });
});
