import type { SchoolPaymentSettings } from "@courselit/api-contract";

export type PaymentKeyField =
  | "stripePublishableKey"
  | "stripeSecretKey"
  | "razorpayKeyId"
  | "razorpayKeySecret";

export type PaymentKeyInput = {
  stripeKey: string;
  stripeSecret: string;
  razorpayKey: string;
  razorpaySecret: string;
};

/** Whether the form changes the payment gateway, rather than only the currency. */
export function paymentSettingsChanged(
  method: string,
  input: PaymentKeyInput,
  saved: SchoolPaymentSettings | null,
): boolean {
  if (method !== (saved?.provider ?? "")) return true;
  if (method === "stripe") {
    return (
      input.stripeKey !== (saved?.stripe?.publishableKey ?? "") ||
      input.stripeSecret !== ""
    );
  }
  if (method === "razorpay") {
    return (
      input.razorpayKey !== (saved?.razorpay?.keyId ?? "") ||
      input.razorpaySecret !== ""
    );
  }
  return false;
}

/**
 * The keys a payment method still needs before it can take money. A blank
 * field keeps the value saved before, so it is missing only when nothing was
 * saved either (#1164).
 */
export function missingPaymentKeys(
  method: string,
  input: PaymentKeyInput,
  saved: SchoolPaymentSettings | null,
): Partial<Record<PaymentKeyField, string>> {
  const errors: Partial<Record<PaymentKeyField, string>> = {};
  if (method === "stripe") {
    if (!input.stripeKey.trim() && !saved?.stripe?.publishableKey) {
      errors.stripePublishableKey = "Enter your Stripe publishable key.";
    }
    if (!input.stripeSecret.trim() && !saved?.stripe?.secretConfigured) {
      errors.stripeSecretKey =
        "Enter your Stripe secret key. Checkout can't take payments without it.";
    }
  }
  if (method === "razorpay") {
    if (!input.razorpayKey.trim() && !saved?.razorpay?.keyId) {
      errors.razorpayKeyId = "Enter your Razorpay key.";
    }
    if (!input.razorpaySecret.trim() && !saved?.razorpay?.secretConfigured) {
      errors.razorpayKeySecret =
        "Enter your Razorpay secret key. Checkout can't take payments without it.";
    }
  }
  return errors;
}
