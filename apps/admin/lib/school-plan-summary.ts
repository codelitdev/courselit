/**
 * Wording for the school's CourseLit plan on Billing and plan. A trial is
 * either the cardless CourseLit trial (`courseLitTrial`) or a plan started
 * with a card at checkout (`status: "trialing"`), billed when the trial ends.
 */

export type PlanSummaryInput = {
  plan: "pro" | "business" | null;
  status: string | null;
  courseLitTrial: boolean;
};

/** Whether the school runs on a trial and its trial limits. */
export function onSchoolTrial(plan: PlanSummaryInput): boolean {
  return plan.courseLitTrial || plan.status === "trialing";
}

/** The line under the plan's name. */
export function planSummary(
  plan: PlanSummaryInput,
  price: string | null,
  trialEnds: string | null,
): string {
  if (plan.courseLitTrial) {
    return "A free trial with every Business feature. Pick Pro or Business before it ends to keep your school running.";
  }
  if (plan.status === "trialing") {
    const then = price ? `, then ${price}` : "";
    return `Free trial${trialEnds ? ` until ${trialEnds}` : ""}${then}. Removing CourseLit branding, public custom code and the plan's full email and storage allowances start with your first payment.`;
  }
  return `${price ? `${price}. ` : ""}Billed through your CourseLit account.`;
}

/** When the trial ends or the plan renews. */
export function planScheduleLine(
  plan: PlanSummaryInput,
  trialEnds: string | null,
  renewsOn: string | null,
): string {
  if (trialEnds) {
    return plan.courseLitTrial
      ? `Your free trial ends on ${trialEnds}.`
      : `Your free trial ends on ${trialEnds}. Your first payment is taken then, unless you cancel before.`;
  }
  return renewsOn ? `Renews on ${renewsOn}.` : "Renews automatically.";
}
