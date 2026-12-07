/**
 * Whether a school can take payments for paid plans, shared by the API (which
 * enforces it) and the admin (which disables paid plan types without it).
 */

export type PaymentProviderStatus = {
  provider?: "stripe" | "razorpay" | null;
  stripe?: { publishableKey?: string | null; secretConfigured?: boolean | null };
  razorpay?: { keyId?: string | null; secretConfigured?: boolean | null };
};

/** The selected provider has both its public key and its secret saved. */
export function hasConfiguredPaymentProvider(settings: PaymentProviderStatus): boolean {
  if (settings.provider === "stripe") {
    return Boolean(settings.stripe?.publishableKey && settings.stripe?.secretConfigured);
  }
  if (settings.provider === "razorpay") {
    return Boolean(settings.razorpay?.keyId && settings.razorpay?.secretConfigured);
  }
  return false;
}

/** Plans that charge money and so need a payment provider to be bought. */
export function isPaidPlanKind(kind: string): boolean {
  return kind !== "free";
}

/**
 * The plans a learner can actually choose: every free plan, and paid plans only
 * while the school has a payment provider.
 */
export function purchasablePlans<T extends { kind: string }>(
  plans: readonly T[],
  paymentsConfigured: boolean,
): T[] {
  return paymentsConfigured ? [...plans] : plans.filter((plan) => !isPaidPlanKind(plan.kind));
}
