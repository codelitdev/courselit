/**
 * The CourseLit plan picker is the setup wizard's plan step. It is reached
 * during onboarding, and later from Billing and plan ("Choose a plan",
 * `/onboarding/setup?plan=1`) by a school that may already be live (#1007).
 */

export const BILLING_PAGE_HREF = "/account/billing";

/** The plan picker of a school that isn't live yet (or wants to change plans). */
export const CHOOSE_PLAN_HREF = "/onboarding/setup?plan=1";

/** School statuses that are offline until the owner picks a plan. */
const OFFLINE_STATUSES = new Set(["pending_checkout", "imported"]);

export type PlanPickerMode =
  /** The plan step of an unfinished setup: "Pick a plan to go live". */
  | "onboarding"
  /** A school that already went live: pick or change the CourseLit plan only. */
  | "manage";

/**
 * Whether the school already went live through setup. A finished setup, or
 * one that reached the "You're live" step, counts, unless the school itself
 * is still offline waiting for a plan.
 */
export function schoolAlreadyLive(input: {
  onboardingStatus: "in_progress" | "complete";
  onboardingStep: string;
  schoolStatus?: string | null;
}): boolean {
  if (input.schoolStatus && OFFLINE_STATUSES.has(input.schoolStatus)) return false;
  return input.onboardingStatus === "complete" || input.onboardingStep === "live";
}

/**
 * Whether a setup left on the plan step (e.g. "Finish later") has nothing left
 * to do there because the school is online anyway, such as one on its trial
 * or one whose plan was bought from Billing and plan. The plan step only puts
 * a school online, so resuming it would wrongly say "Pick a plan to go live"
 * and "Not live yet" (#1007). Without the billing state it stays unfinished.
 * This settles resuming only: a return from the onboarding checkout still
 * goes live (see `resolveSetupEntry`).
 */
export function planStepSettled(input: {
  onboardingStep: string;
  billing: OnboardingBilling | null | undefined;
  schoolStatus?: string | null;
}): boolean {
  if (input.onboardingStep !== "plan" || !input.billing) return false;
  return schoolGoesLive({ billing: input.billing, schoolStatus: input.schoolStatus });
}

export type SetupEntry =
  /** Leave the wizard for the dashboard. */
  | { kind: "dashboard" }
  /** Back from a plan checkout started by a live school: show Billing and plan. */
  | { kind: "billing" }
  /** Open the plan step. */
  | { kind: "plan"; mode: PlanPickerMode }
  /** Back from the onboarding checkout: confirm the payment and go live. */
  | { kind: "checkout-return" }
  /** Continue the unfinished setup where it stopped. */
  | { kind: "resume" };

/**
 * Where `/onboarding/setup` takes an existing school's visitor. The plan
 * picker (`?plan=1`) stays open for a finished setup on a hosted deployment,
 * so the Billing page's "Choose a plan" link works when loaded directly; it
 * used to bounce every finished school to the dashboard.
 */
export function resolveSetupEntry(input: {
  isOwner: boolean;
  /** CourseLit plans are sold here (cloud billing). */
  billingRequired: boolean;
  alreadyLive: boolean;
  onboardingStatus: "in_progress" | "complete";
  /** The setup stopped on the plan step of a school that is online anyway. */
  planSettled?: boolean;
  /** This browser started the checkout from the plan-only (manage) picker. */
  managedCheckout?: boolean;
  choosePlan: boolean;
  checkoutReturn: boolean;
}): SetupEntry {
  if (!input.isOwner) return { kind: "dashboard" };
  if (input.alreadyLive) {
    // Going live again would re-apply the setup draft over later edits.
    if (input.checkoutReturn) return { kind: "billing" };
    if (input.choosePlan && input.billingRequired) return { kind: "plan", mode: "manage" };
    if (input.onboardingStatus === "complete") return { kind: "dashboard" };
    return { kind: "resume" };
  }
  if (input.checkoutReturn) {
    // A paid onboarding checkout also leaves the plan step settled, so only a
    // checkout started from the manage picker skips going live.
    return input.planSettled && input.managedCheckout
      ? { kind: "billing" }
      : { kind: "checkout-return" };
  }
  if (input.choosePlan && input.billingRequired) {
    // A school that is online anyway only picks or changes its plan (#1007).
    return { kind: "plan", mode: input.planSettled ? "manage" : "onboarding" };
  }
  if (input.onboardingStatus === "complete") return { kind: "dashboard" };
  // Nothing is left on the plan step of a school that is online (#1007).
  if (input.planSettled) return { kind: "dashboard" };
  return { kind: "resume" };
}

/**
 * Whether CourseLit plans are sold on this deployment. A catalog that could
 * not be verified looks like the self-hosted one (no revision, no checkout),
 * so the school's own billing state settles it when it is known.
 */
export function isHostedDeployment(
  catalog: { catalogRevision: number | null; checkoutAvailable: boolean } | null,
  billingRequired?: boolean,
): boolean {
  if (billingRequired !== undefined) return billingRequired;
  if (!catalog) return true;
  return !(catalog.catalogRevision === null && catalog.checkoutAvailable === false);
}

/** The school's CourseLit billing, as `GET /v1/school/onboarding` reports it. */
export type OnboardingBilling = { required: boolean; entitled: boolean };

/**
 * Whether the school is online for learners once setup finishes. A school on a
 * paid plan or a running trial (or a deployment without CourseLit plans) is;
 * one waiting for its plan, such as an additional school in
 * `pending_checkout` (one trial per account), is not. Without the billing
 * state the school's own status decides.
 */
export function schoolGoesLive(input: {
  billing: OnboardingBilling | null;
  schoolStatus?: string | null;
}): boolean {
  if (input.schoolStatus === "suspended") return false;
  if (input.billing) return !input.billing.required || input.billing.entitled;
  return !(input.schoolStatus && OFFLINE_STATUSES.has(input.schoolStatus));
}

/**
 * A covered school whose site isn't up yet: right after the checkout a
 * background job still has to switch it on. Until then the wizard doesn't
 * say it is live (#1336).
 */
export function siteSwitchingOn(input: {
  online: boolean;
  schoolStatus?: string | null;
}): boolean {
  return input.online && OFFLINE_STATUSES.has(input.schoolStatus ?? "");
}

export type AfterBrand =
  /** Put the setup online: the school is covered (trial, plan or self-hosted). */
  | { kind: "live" }
  /** Open the plan step to pick a plan and pay. */
  | { kind: "plan" }
  /** Save the setup, but say the school stays offline until a plan is picked. */
  | { kind: "offline" };

/**
 * Where the wizard goes after "Your site". A hosted school that isn't covered
 * by a plan picks one; when checkout can't start here, the setup is still
 * saved and the wizard ends saying the site isn't live yet. `billing` is null
 * when it couldn't be read.
 */
export function afterBrandStep(input: {
  billing: OnboardingBilling | null;
  hosted: boolean;
  checkoutAvailable: boolean;
}): AfterBrand {
  const required = input.billing ? input.billing.required : input.hosted;
  if (!required) return { kind: "live" };
  if (input.billing?.entitled) return { kind: "live" };
  return input.checkoutAvailable ? { kind: "plan" } : { kind: "offline" };
}

/** Whether the plan prices are known and a checkout can start. */
export function planPricesAvailable(
  catalog: { checkoutAvailable: boolean; offers: readonly unknown[] } | null,
): boolean {
  return Boolean(catalog?.checkoutAvailable && catalog.offers.length > 0);
}

export type PlanPickerCopy = {
  title: string;
  sub: string;
  hint: string;
  /** Under "Taking you to checkout". */
  checkoutSub: string;
  /** The preview pane's badge; null shows none. */
  badge: { tone: "ok" | "wait"; label: string } | null;
  leaveLabel: string;
};

/**
 * The free trial this account's checkout includes, from the catalog: the
 * longest `trialDays` of its offers (the API sends 0 once the account used
 * its one trial).
 */
export function catalogTrialDays(
  catalog: { offers: ReadonlyArray<{ trialDays: number }> } | null | undefined,
): number {
  return Math.max(0, ...(catalog?.offers ?? []).map((offer) => offer.trialDays || 0));
}

export function planPickerCopy(input: {
  mode: PlanPickerMode;
  schoolName: string;
  schoolStatus?: string | null;
  /** The free trial this checkout includes; 0 or unset for none. */
  trialDays?: number;
}): PlanPickerCopy {
  const trialDays = input.trialDays ?? 0;
  if (input.mode === "onboarding" && trialDays > 0) {
    return {
      title: `Start your ${trialDays}-day free trial`,
      sub: `${input.schoolName} is ready. Pick a plan and add a card to put it online for learners. You won't be charged during the trial.`,
      hint: `You'll add your card on the CourseLit checkout page. Your first payment is taken when the ${trialDays}-day trial ends, unless you cancel before then.`,
      checkoutSub: `Add your card on our secure checkout page. Nothing is charged until your ${trialDays}-day trial ends. When you're back, ${input.schoolName} goes live.`,
      badge: { tone: "wait", label: "Not live yet" },
      leaveLabel: "Finish later",
    };
  }
  if (input.mode === "onboarding") {
    return {
      title: "Pick a plan to go live",
      sub: `${input.schoolName} is ready. Start a plan to put it online for learners.`,
      hint: "You'll pay on the CourseLit checkout page, then come straight back here as your school goes live.",
      checkoutSub: `Pay for your CourseLit plan on our secure checkout page. When you're back, ${input.schoolName} goes live.`,
      badge: { tone: "wait", label: "Not live yet" },
      leaveLabel: "Finish later",
    };
  }
  const readOnly = input.schoolStatus === "read_only";
  const trialNote =
    trialDays > 0
      ? ` Your plan starts with a ${trialDays}-day free trial: you're charged when it ends.`
      : "";
  return {
    title: readOnly ? "Pick a plan to keep going" : "Choose your plan",
    sub: readOnly
      ? `${input.schoolName} is read-only. Start a plan to make changes again.`
      : `${input.schoolName} is live. Pick the plan that keeps it running for your learners.`,
    hint: `You'll pay on the CourseLit checkout page, then come back to Billing and plan.${trialNote}`,
    checkoutSub: "Pay for your CourseLit plan on our secure checkout page. When you're back, your plan shows on Billing and plan.",
    badge: readOnly
      ? { tone: "wait", label: "Read-only" }
      : { tone: "ok", label: "Live" },
    leaveLabel: "Back to billing",
  };
}

/**
 * The note after a confirmed return from checkout. A checkout trial charged
 * nothing yet, so it names the first payment date instead of a payment.
 */
export function checkoutConfirmation(input: {
  planSummary: string;
  schoolName: string;
  trialEndsAt: string | null;
}): { title: string; text: string } {
  const ends = input.trialEndsAt ? new Date(input.trialEndsAt) : null;
  if (ends && !Number.isNaN(ends.valueOf())) {
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(ends);
    return {
      title: "Free trial started.",
      text: `${input.planSummary} for ${input.schoolName}. Your first payment is on ${date}.`,
    };
  }
  return { title: "Payment confirmed.", text: `${input.planSummary} for ${input.schoolName}.` };
}
