import {
  type OnboardingBilling,
  planStepSettled,
  schoolAlreadyLive,
} from "@/lib/plan-picker";

/** Remembers, per browser session, that the Resume dialog was already offered. */
export const RESUME_PROMPTED_KEY = "courselit.onboarding.resume-prompted";

export function wasResumePrompted(): boolean {
  try {
    return window.sessionStorage.getItem(RESUME_PROMPTED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markResumePrompted(): void {
  try {
    window.sessionStorage.setItem(RESUME_PROMPTED_KEY, "1");
  } catch {
    // Without storage the prompt can repeat; that is acceptable.
  }
}

/**
 * Whether a first page load may be sent to the Resume dialog. Only the overview
 * is: any other address was opened on purpose. The wizard itself opens some in
 * new tabs, which start without the "already offered" flag.
 */
export function resumeOfferedAt(path: string): boolean {
  return path === "/";
}

/** Remembers which school's plan checkout started from the manage picker. */
export const MANAGED_CHECKOUT_KEY = "courselit.onboarding.managed-checkout";

export function markManagedCheckout(schoolId: string): void {
  try {
    window.sessionStorage.setItem(MANAGED_CHECKOUT_KEY, schoolId);
  } catch {
    // Without storage the return confirms the checkout like onboarding does.
  }
}

/** Whether this school's checkout started from the manage picker; forgets it. */
export function takeManagedCheckout(schoolId: string): boolean {
  try {
    const value = window.sessionStorage.getItem(MANAGED_CHECKOUT_KEY);
    window.sessionStorage.removeItem(MANAGED_CHECKOUT_KEY);
    return value === schoolId;
  } catch {
    return false;
  }
}

/**
 * Whether to offer "Pick up where you left off?": only while setup is under
 * way, never again once the owner has said so for this school, and never for a
 * school that is already live: one whose setup reached "You're live", or one
 * that stopped on the plan step while online anyway, such as one on its trial
 * (see `planStepSettled`, #1007).
 */
export function shouldOfferResume(
  onboarding:
    | {
        status?: string;
        step?: string;
        resumePromptHidden?: boolean;
        billing?: OnboardingBilling | null;
      }
    | null
    | undefined,
  schoolStatus?: string | null,
): boolean {
  if (onboarding?.status !== "in_progress" || onboarding.resumePromptHidden === true) {
    return false;
  }
  const step = onboarding.step ?? "";
  if (
    schoolAlreadyLive({
      onboardingStatus: "in_progress",
      onboardingStep: step,
      schoolStatus,
    })
  ) {
    return false;
  }
  return !planStepSettled({
    onboardingStep: step,
    billing: onboarding.billing,
    schoolStatus,
  });
}
