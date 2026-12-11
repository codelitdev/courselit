import { formatMoney } from "@courselit/api-contract/money";
import { hasConfiguredPaymentProvider } from "@courselit/api-contract/payment-readiness";
import {
  MAX_TRIAL_DAYS,
  type TrialCapability,
  trialCapability,
} from "@courselit/api-contract/payment-trials";

/** The trial length preselected when a creator turns a trial on. */
export const DEFAULT_TRIAL_DAYS = 7;

/** Readable copy for the API's trial refusals when a plan is saved. */
export const TRIAL_REASON_MESSAGES: Readonly<Record<string, string>> = {
  trial_needs_open_community:
    "Free trials need the community to let everyone in. Turn off member approval, or turn off the trial.",
  trial_unsupported: "Your payment provider can't offer free trials.",
  trial_days_out_of_range: "Your payment provider can't offer a trial this long.",
  trial_requires_payment_method: "Your payment provider needs a card to start a trial.",
  trial_needs_subscription: "Free trials are only for subscription plans.",
};

/**
 * Readable copy for a trial refusal, or null when the error isn't one. The
 * webhook re-sync on a school's first trial fails with the provider's own
 * words in `message`.
 */
export function trialErrorMessage(
  details: { reason?: unknown; message?: unknown } | null | undefined,
): string | null {
  const reason = typeof details?.reason === "string" ? details.reason : null;
  if (reason === "payment_webhook_failed") {
    const detail = typeof details?.message === "string" ? ` ${details.message}` : "";
    return `Free trials need your payment provider's webhook, and it couldn't be updated.${detail} Check your payment settings and try again.`;
  }
  return (reason && TRIAL_REASON_MESSAGES[reason]) || null;
}

type TrialPaymentSettings = Parameters<typeof hasConfiguredPaymentProvider>[0] & {
  trials?: TrialCapability | null;
};

/**
 * What the school's payment provider can do for trials. Unsupported until a
 * provider is fully set up; the API's own answer wins when it sends one.
 */
export function planTrialCapability(
  settings: TrialPaymentSettings | null | undefined,
): TrialCapability {
  if (!settings || !hasConfiguredPaymentProvider(settings)) {
    return { supported: false, reason: "no_payment_provider" };
  }
  return settings.trials ?? trialCapability(settings.provider);
}

export type TrialControls =
  | { show: false }
  | {
      show: true;
      /** The longest trial the creator can pick. */
      maxDays: number;
      /** The provider can start a trial without a card, so the creator chooses. */
      showCardOption: boolean;
      /** Why a trial can't be turned on, or null when it can. */
      blockedReason: string | null;
    };

/** Which trial controls the plan editor shows. */
export function trialControls({
  kind,
  capability,
  communityRequiresApproval = false,
}: {
  kind: string;
  capability: TrialCapability;
  communityRequiresApproval?: boolean;
}): TrialControls {
  if (kind !== "subscription" || !capability.supported) return { show: false };
  return {
    show: true,
    maxDays: Math.min(MAX_TRIAL_DAYS, capability.maxDays),
    showCardOption: capability.paymentMethod === "optional",
    blockedReason: communityRequiresApproval
      ? "This community approves new members, so it can't offer free trials. Let everyone in under Who gets in to offer one."
      : null,
  };
}

export type TrialFormState = {
  enabled: boolean;
  /** The length field as typed. */
  days: string;
  requiresCard: boolean;
};

/** The editor's starting state for a plan (or a new one). */
export function initialTrialForm(
  plan: { trialDays?: number | null; trialRequiresPaymentMethod?: boolean } | null,
): TrialFormState {
  return {
    enabled: Boolean(plan?.trialDays),
    days: String(plan?.trialDays ?? DEFAULT_TRIAL_DAYS),
    requiresCard: plan?.trialRequiresPaymentMethod ?? true,
  };
}

export type TrialBody = {
  trialDays?: number | null;
  trialRequiresPaymentMethod?: boolean;
};

/**
 * The trial fields a plan save sends, or an error to show. Non-subscription
 * plans clear any trial. When the provider can't offer trials the fields are
 * left out, so saving other changes keeps the plan's trial setting; the
 * creator can still remove it (`enabled: false`). The same goes for a
 * community that approves members (`blocked`): a trial can't be turned on
 * there, and one set earlier is kept until the creator removes it.
 *
 * A trial the creator didn't touch (`touched` is false and `form` still
 * equals `initial`) is left out too. Otherwise renaming a plan whose trial
 * checkout drops (the school switched to a provider that always needs a card)
 * would send the trial again and quietly turn it back on. Any edit to the
 * trial controls, even one the creator undid (turning the trial off and on
 * again), counts as touching it, so that one save sends the trial again.
 */
export function trialBody({
  kind,
  capability,
  form,
  hadTrial,
  initial,
  touched = false,
  blocked = false,
}: {
  kind: string;
  capability: TrialCapability;
  form: TrialFormState;
  hadTrial: boolean;
  /** The form as the plan was loaded; omit for a new plan. */
  initial?: TrialFormState;
  /** The creator changed a trial control while editing. */
  touched?: boolean;
  blocked?: boolean;
}): { body: TrialBody } | { error: string } {
  if (kind !== "subscription") return { body: { trialDays: null } };
  if (
    hadTrial &&
    initial &&
    !touched &&
    form.enabled === initial.enabled &&
    form.days.trim() === initial.days &&
    form.requiresCard === initial.requiresCard
  ) {
    return { body: {} };
  }
  if (!form.enabled) {
    return { body: hadTrial || capability.supported ? { trialDays: null } : {} };
  }
  if (!capability.supported || blocked) return { body: {} };
  const maxDays = Math.min(MAX_TRIAL_DAYS, capability.maxDays);
  const days = Number(form.days);
  if (!Number.isInteger(days) || days < 1 || days > maxDays) {
    return {
      error: `Trial length must be a whole number of days from 1 to ${maxDays}.`,
    };
  }
  return {
    body: {
      trialDays: days,
      trialRequiresPaymentMethod:
        capability.paymentMethod === "always" ? true : form.requiresCard,
    },
  };
}

type TrialPlan = {
  kind: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  subscriptionYearlyAmount?: number | null;
  trialDays?: number | null;
};

/** "7-day free trial, then $29.00/month", or null when the plan has no trial. */
export function trialSummary(plan: TrialPlan, currency: string): string | null {
  if (plan.kind !== "subscription" || !plan.trialDays) return null;
  const interval =
    plan.billingInterval ?? (plan.subscriptionYearlyAmount != null ? "year" : "month");
  return `${plan.trialDays}-day free trial, then ${formatMoney(plan.amountMinor, currency)}/${interval}`;
}

/** Why checkout sells a plan without its trial, in plain words. */
export function trialIssueText(issue: string | null | undefined): string | null {
  switch (issue) {
    case null:
    case undefined:
    case "":
      return null;
    case "trial_unsupported":
      return "Your payment provider can't offer free trials, so checkout sells this plan without the trial.";
    case "trial_days_out_of_range":
      return "Your payment provider can't offer a trial this long, so checkout sells this plan without the trial. Shorten the trial to offer it.";
    case "trial_requires_payment_method":
      return "Your payment provider needs a card to start a trial, so checkout sells this plan without the trial. Require a card to offer it.";
    case "trial_needs_open_community":
      return "This community approves new members, so checkout sells this plan without the trial.";
    default:
      return "Checkout can't offer this plan's free trial right now, so it sells the plan without it.";
  }
}
