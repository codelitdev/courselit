import type { CourseLitPlan } from "./types";

/** What paying yearly saves over twelve monthly payments. */
export type YearlySaving = {
  /** In the currency's minor unit. */
  amountMinor: number;
  /** Rounded to a whole percent of twelve monthly payments; at least 1. */
  percent: number;
};

/**
 * The saving of a yearly price over twelve monthly ones, both in the minor
 * unit. Null when yearly costs as much or more, or saves less than 1%.
 */
export function yearlySaving(
  monthlyMinor: number,
  yearlyMinor: number,
): YearlySaving | null {
  if (!(monthlyMinor > 0) || !(yearlyMinor > 0)) return null;
  const twelveMonths = monthlyMinor * 12;
  const amountMinor = twelveMonths - yearlyMinor;
  if (amountMinor <= 0) return null;
  const percent = Math.round((amountMinor / twelveMonths) * 100);
  if (percent < 1) return null;
  return { amountMinor, percent };
}

/** What a plan gives access to, so two plans can be told apart by access alone. */
function accessKey(plan: CourseLitPlan): string {
  const products = plan.includesAllProducts
    ? "*"
    : (plan.includedProductSummaries ?? [])
        .map((product) => product.id)
        .sort()
        .join(",");
  const spaces = (plan.unlockedSpaces ?? [])
    .map((space) => space.id)
    .sort()
    .join(",");
  return `${products}|${spaces}`;
}

function billedEvery(plan: CourseLitPlan, interval: "month" | "year") {
  return plan.type === "subscription" && plan.billingInterval === interval;
}

/**
 * The saving of each yearly subscription plan over the monthly plan that
 * gives the same access (same products and spaces), keyed by the yearly
 * plan's id. A yearly plan gets no saving when no monthly plan, or more than
 * one, matches it, since then it isn't clear what it is compared with.
 */
export function yearlySavings(plans: CourseLitPlan[]): Map<string, YearlySaving> {
  const savings = new Map<string, YearlySaving>();
  const monthly = plans.filter((plan) => billedEvery(plan, "month"));
  for (const plan of plans) {
    if (!billedEvery(plan, "year")) continue;
    const key = accessKey(plan);
    const matches = monthly.filter(
      (candidate) => candidate.currency === plan.currency && accessKey(candidate) === key,
    );
    if (matches.length !== 1) continue;
    const saving = yearlySaving(matches[0]!.amountMinor, plan.amountMinor);
    if (saving) savings.set(plan.id, saving);
  }
  return savings;
}

/** One thing a plan unlocks, in the order a plan card lists them. */
export type PlanUnlock =
  | { kind: "all-products"; id: "all-products" }
  | { kind: "product"; id: string; name: string }
  | { kind: "space"; id: string; name: string };

/**
 * What a community plan unlocks besides the community: its products (or all
 * of them), then its spaces. Only names the public plan list returns, so
 * drafts and course discussions never show.
 */
export function planUnlocks(plan: CourseLitPlan): PlanUnlock[] {
  const products: PlanUnlock[] = plan.includesAllProducts
    ? [{ kind: "all-products", id: "all-products" }]
    : (plan.includedProductSummaries ?? []).map((product) => ({
        kind: "product" as const,
        id: product.id,
        name: product.title,
      }));
  const spaces: PlanUnlock[] = (plan.unlockedSpaces ?? []).map((space) => ({
    kind: "space" as const,
    id: space.id,
    name: space.name,
  }));
  return [...products, ...spaces];
}
