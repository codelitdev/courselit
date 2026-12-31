/**
 * What each school payment provider can do for free trials on subscription
 * plans, shared by the API (which validates plans and builds checkouts) and the
 * admin (which hides trial options a provider can't honour).
 *
 * A gateway supports trials only if it passes the evaluation checklist in
 * docs/trial-period-during-checkouts.md ("Evaluating a new gateway").
 */

/** The longest trial CourseLit offers, whatever the gateway allows. */
export const MAX_TRIAL_DAYS = 90;

/**
 * The checkout metadata key that marks a trial checkout. Adapters map trial
 * events only when it is present, so subscriptions without a trial behave as
 * they always have.
 */
export const TRIAL_METADATA_KEY = "courselit_trial_days";

export type TrialCapability =
  | { supported: false; reason: string }
  | {
      supported: true;
      /** "always": the gateway can't start a trial without a payment method. */
      paymentMethod: "always" | "optional";
      /** The gateway's own limit, capped at `MAX_TRIAL_DAYS`. */
      maxDays: number;
      /** The gateway can start a coupon's discount at the first paid invoice after the trial. */
      trialDiscounts: boolean;
      /**
       * The refundable payment the gateway takes to confirm the payment
       * method when a trial starts (Razorpay's ₹5), or absent for none.
       */
      verification?: { amountMinor: number; currency: string };
    };

export const PAYMENT_TRIAL_CAPABILITIES = {
  stripe: {
    supported: true,
    // Stripe can start a trial without a card, but learners have nowhere to add
    // one before the trial ends, so it isn't offered until they do (#1406).
    paymentMethod: "always",
    maxDays: MAX_TRIAL_DAYS,
    trialDiscounts: false,
  },
  razorpay: {
    supported: true,
    // The learner authorises a refundable ₹5 to start the subscription.
    paymentMethod: "always",
    maxDays: MAX_TRIAL_DAYS,
    trialDiscounts: false,
    verification: { amountMinor: 500, currency: "INR" },
  },
} as const satisfies Record<"stripe" | "razorpay", TrialCapability>;

const UNSUPPORTED: TrialCapability = {
  supported: false,
  reason: "no_payment_provider",
};

/** The trial capability of a provider, or unsupported for none or an unknown one. */
export function trialCapability(provider: string | null | undefined): TrialCapability {
  if (provider === "stripe" || provider === "razorpay") {
    return PAYMENT_TRIAL_CAPABILITIES[provider];
  }
  return UNSUPPORTED;
}

export type TrialCheckoutRequest = {
  days: number;
  requirePaymentMethod: boolean;
};

/**
 * Why a provider can't start this trial, or null when it can. Used by the API
 * before it offers a trial, and by every adapter as a last guard.
 */
export function trialRefusal(
  capability: TrialCapability,
  trial: TrialCheckoutRequest,
): string | null {
  if (!capability.supported) return "trial_unsupported";
  if (!Number.isInteger(trial.days) || trial.days < 1 || trial.days > capability.maxDays) {
    return "trial_days_out_of_range";
  }
  if (!trial.requirePaymentMethod && capability.paymentMethod === "always") {
    return "trial_requires_payment_method";
  }
  return null;
}

/**
 * The refundable amount the provider takes to confirm the payment method when
 * a trial starts, in the minor unit of `currency`, or null when it takes none
 * or takes it in another currency (it can't be shown as a price then).
 */
export function trialVerificationAmountMinor(
  capability: TrialCapability,
  currency: string,
): number | null {
  if (!capability.supported || !capability.verification) return null;
  return capability.verification.currency === currency.toUpperCase()
    ? capability.verification.amountMinor
    : null;
}
