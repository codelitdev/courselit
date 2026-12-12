import { describe, expect, it } from "bun:test";
import type { SchoolPaymentSettings } from "@courselit/api-contract";
import { missingPaymentKeys } from "./payment-keys";

const empty = { stripeKey: "", stripeSecret: "", razorpayKey: "", razorpaySecret: "" };

function saved(stripe: { publishableKey: string; secretConfigured: boolean }) {
  return {
    provider: "stripe",
    stripe,
    razorpay: { keyId: "", secretConfigured: false },
  } as unknown as SchoolPaymentSettings;
}

describe("missingPaymentKeys (#1164)", () => {
  it("refuses Stripe with only the publishable key when no secret was saved", () => {
    const errors = missingPaymentKeys(
      "stripe",
      { ...empty, stripeKey: "pk_test_1" },
      null,
    );
    expect(Object.keys(errors)).toEqual(["stripeSecretKey"]);
  });

  it("keeps the saved secret when the field is left blank", () => {
    expect(
      missingPaymentKeys(
        "stripe",
        { ...empty, stripeKey: "pk_test_1" },
        saved({ publishableKey: "pk_test_1", secretConfigured: true }),
      ),
    ).toEqual({});
  });

  it("accepts both Stripe keys on a first save", () => {
    expect(
      missingPaymentKeys(
        "stripe",
        { ...empty, stripeKey: "pk_test_1", stripeSecret: "sk_test_1" },
        null,
      ),
    ).toEqual({});
  });

  it("asks for every missing Razorpay key", () => {
    expect(Object.keys(missingPaymentKeys("razorpay", empty, null))).toEqual([
      "razorpayKeyId",
      "razorpayKeySecret",
    ]);
  });

  it("asks for nothing when no payment method is picked", () => {
    expect(missingPaymentKeys("", empty, null)).toEqual({});
  });
});
