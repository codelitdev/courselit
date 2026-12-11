/**
 * Free trials at checkout (docs/trial-period-during-checkouts.md). The API
 * decides whether a plan has a trial and whether the signed-in learner can
 * still start it; these helpers only work out what the checkout page says.
 */

/** The trial fields of a checkout session. */
export type CheckoutTrialSession = {
  planType: "free" | "onetime" | "emi" | "subscription";
  /** The trial this checkout offers, in days; null for none. */
  trialDays: number | null;
  /** The signed-in learner can still start the trial. */
  trialAvailable: boolean;
  /** When the first charge happens if the trial starts now. */
  firstChargeAt: string | null;
  trialRequiresPaymentMethod: boolean;
};

export type CheckoutTrialState =
  /** The plan has no trial (or the provider can't honour it). */
  | { kind: "none" }
  /** Nobody is signed in yet, so it isn't known whether the trial is left. */
  | { kind: "advertised"; days: number }
  /** The signed-in learner has used their trial: normal price and button. */
  | { kind: "used"; days: number }
  /** The learner starts the trial: nothing is due today. */
  | {
      kind: "available";
      days: number;
      firstChargeAt: Date | null;
      requiresPaymentMethod: boolean;
    };

/**
 * What the checkout offers. `signedIn` is undefined while the sign-in check
 * is still running.
 */
export function checkoutTrialState(
  session: CheckoutTrialSession,
  { signedIn }: { signedIn: boolean | undefined },
): CheckoutTrialState {
  const days = session.trialDays;
  if (session.planType !== "subscription" || !days || days < 1) return { kind: "none" };
  if (session.trialAvailable) {
    const firstCharge = session.firstChargeAt ? new Date(session.firstChargeAt) : null;
    return {
      kind: "available",
      days,
      firstChargeAt:
        firstCharge && !Number.isNaN(firstCharge.getTime()) ? firstCharge : null,
      requiresPaymentMethod: session.trialRequiresPaymentMethod,
    };
  }
  return signedIn ? { kind: "used", days } : { kind: "advertised", days };
}

/** Whether the learner starts a free trial with this checkout. */
export function startsTrial(state: CheckoutTrialState): boolean {
  return state.kind === "available";
}

/**
 * What is due today: nothing when the trial starts, else the session's
 * amount. Display only; the session's `amountMinor` stays the post-trial
 * price.
 */
export function dueTodayMinor(
  session: { amountMinor: number },
  state: CheckoutTrialState,
): number {
  return startsTrial(state) ? 0 : session.amountMinor;
}

/**
 * The plan as the picker shows it. A learner gets one trial per product or
 * community, whatever the plan, so once theirs is used no plan advertises one.
 */
export function pickerPlan<P extends { trialDays?: number | null }>(
  plan: P,
  state: CheckoutTrialState,
): P {
  return state.kind === "used" && plan.trialDays ? { ...plan, trialDays: null } : plan;
}

/** A `checkout.trial.*` line under the total. */
export type CheckoutTrialNote =
  | { key: "firstCharge"; date: Date }
  | { key: "cancelBeforeCharge" }
  | { key: "noCardNeeded" }
  | { key: "verificationCharge"; amountMinor: number }
  | { key: "alreadyUsed" };

/**
 * The lines under the order total, in order. `verificationAmountMinor` is
 * the refundable amount a provider charges to confirm the payment method
 * when the trial starts (Razorpay's ₹5), or null when it charges nothing.
 */
export function checkoutTrialNotes(
  state: CheckoutTrialState,
  { verificationAmountMinor = null }: { verificationAmountMinor?: number | null } = {},
): CheckoutTrialNote[] {
  if (state.kind === "used") return [{ key: "alreadyUsed" }];
  if (state.kind !== "available") return [];
  const notes: CheckoutTrialNote[] = [];
  if (state.firstChargeAt) {
    notes.push({ key: "firstCharge", date: state.firstChargeAt });
    notes.push({ key: "cancelBeforeCharge" });
  }
  if (!state.requiresPaymentMethod) {
    notes.push({ key: "noCardNeeded" });
  } else if (verificationAmountMinor && verificationAmountMinor > 0) {
    notes.push({ key: "verificationCharge", amountMinor: verificationAmountMinor });
  }
  return notes;
}
