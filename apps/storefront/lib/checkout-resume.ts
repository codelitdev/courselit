import { type CheckoutAttemptStatus, checkoutSucceeded } from "./checkout-thank-you";

/**
 * Whether a checkout still waiting for its payment reads as unfinished. The
 * payment page marks its return address once the learner has paid, so without
 * that mark they came back without paying (#1376).
 */
export function paymentLeftUnfinished(
  status: CheckoutAttemptStatus,
  paymentSubmitted: boolean,
): boolean {
  return status === "pending" && !paymentSubmitted;
}

/**
 * What "Continue to payment" does with the API's answer:
 * - `pay`: open the same payment again, so nothing is paid twice;
 * - `refresh`: the payment went through (or was settled) meanwhile, so show it;
 * - `restart`: the plan or its price changed, or the checkout expired, so a
 *   new checkout is needed;
 * - `error`: anything else.
 */
export type ResumeStep = "pay" | "refresh" | "restart" | "error";

export function resumeStep(response: { ok: boolean; status: number; body: unknown }): ResumeStep {
  const body = (response.body ?? {}) as {
    status?: CheckoutAttemptStatus;
    checkoutUrl?: string | null;
    checkoutData?: unknown;
    details?: { reason?: string };
  };
  if (response.ok) {
    // Before the link: a paid attempt still carries the one it was paid at.
    if (checkoutSucceeded(body.status ?? null) || (body.status && body.status !== "pending")) {
      return "refresh";
    }
    return body.checkoutUrl || body.checkoutData ? "pay" : "error";
  }
  const reason = body.details?.reason;
  if (reason === "already_member") return "refresh";
  if (reason === "idempotency_key_reused" || response.status === 404) return "restart";
  return "error";
}

/** The plan a new checkout opens with: the same one if still sold, else the default. */
export function planToRestartWith<P extends { id: string; isDefault?: boolean }>(
  plans: readonly P[],
  planId: string,
): P | null {
  return (
    plans.find((plan) => plan.id === planId) ??
    plans.find((plan) => plan.isDefault) ??
    plans[0] ??
    null
  );
}
