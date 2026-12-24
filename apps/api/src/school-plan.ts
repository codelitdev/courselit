import type { BillingEngine } from "@codelitdev/billing/workflows";
import type { Clock } from "@codelitdev/platform";
import { and, eq, gt, isNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { SSO_FEATURE } from "./sso-config.js";
import type { AppDb } from "./types.js";

export const REMOVE_BRANDING_FEATURE = "remove_branding";
export const CODE_INJECTION_FEATURE = "code_injection";
export const SCORM_FEATURE = "scorm";
export const AUDIT_LOG_FEATURE = "audit_log";

/** Features on Pro (docs/wip/plan-limits.md, section 4). */
export const PRO_FEATURES = [REMOVE_BRANDING_FEATURE, CODE_INJECTION_FEATURE] as const;

/** Business has everything Pro has, plus these. */
export const BUSINESS_FEATURES = [
  ...PRO_FEATURES,
  SSO_FEATURE,
  SCORM_FEATURE,
  AUDIT_LOG_FEATURE,
] as const;

/** What each paid plan unlocks, for `planFeatures` at `createBilling`. */
export const PLAN_FEATURES: Record<"pro" | "business", readonly string[]> = {
  pro: PRO_FEATURES,
  business: BUSINESS_FEATURES,
};

/** The features no trial includes, whichever plan it runs on. */
const TRIAL_EXCLUDED_FEATURES: readonly string[] = [
  REMOVE_BRANDING_FEATURE,
  CODE_INJECTION_FEATURE,
];

/**
 * A trial's features: its plan's, minus removing branding and public code
 * injection. Its limits are the deployment's `PLAN_TRIAL_*` settings
 * (plan-limits-config.ts), never the plan's, so a trial can't pick up a paid
 * allowance before its first charge.
 */
export function trialFeatures(plan: "pro" | "business"): readonly string[] {
  return PLAN_FEATURES[plan].filter(
    (feature) => !TRIAL_EXCLUDED_FEATURES.includes(feature),
  );
}

/** The cardless CourseLit trial ran on Business. */
export const TRIAL = { features: trialFeatures("business") } as const;

type CheckoutTrialState = {
  subscriptionStatus: string | null;
  providerTrialEndsAt: Date | null;
  paidThroughAt?: Date | null;
};

/** Providers report a trial's end and the period it opens up to a day apart. */
const TRIAL_END_MARGIN_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a trial's first charge failed: the subscription is past due and
 * nothing was ever paid beyond the trial. The provider keeps retrying, and
 * the school keeps its trial meanwhile.
 */
function firstChargeFailed(state: CheckoutTrialState): boolean {
  return (
    state.subscriptionStatus === "past_due" &&
    Boolean(state.providerTrialEndsAt) &&
    Boolean(state.paidThroughAt) &&
    state.paidThroughAt!.getTime() <=
      state.providerTrialEndsAt!.getTime() + TRIAL_END_MARGIN_MS
  );
}

/**
 * Whether a billing state is a trial started at checkout. Until the trial
 * ends it is one whatever else the provider reports (a cancelled trial runs
 * to its end), except `active`: then a first charge went through. After the
 * end it stays one only while that first charge is failing; a `trialing`
 * state whose end has passed is waiting for the charge and counts as paid.
 */
export function isCheckoutTrial(state: CheckoutTrialState, now: Date): boolean {
  if (state.providerTrialEndsAt === null)
    return state.subscriptionStatus === "trialing";
  if (state.providerTrialEndsAt > now) return state.subscriptionStatus !== "active";
  return firstChargeFailed(state);
}

/**
 * A school's plan, as every feature check, limit check, sync and the Plan
 * settings screen must read it. Nothing else calls billing directly.
 */
export type SchoolPlan =
  | { kind: "oss" }
  | { kind: "paid"; plan: "pro" | "business"; status: string }
  /**
   * A running trial. `checkout`: started with a card at checkout, billed when
   * it ends. `courselit`: the cardless trial schools got before checkout
   * trials, which always ran on Business.
   */
  | {
      kind: "trial";
      plan: "pro" | "business";
      source: "checkout" | "courselit";
      endsAt: Date | null;
    }
  | { kind: "none"; reason: "expired" | "pending_checkout" | "imported" }
  | { kind: "unknown" };

type Billing = Pick<BillingEngine, "commercialState">;

/**
 * Reads the school's plan. The order matters:
 * 1. `oss` mode has every feature.
 * 2. Billing first, so a school that has paid is never treated as a
 *    cardless trial (S18). A billing read error gives `unknown` (S23). A
 *    subscription still in its checkout trial is a trial, not paid.
 * 3. A running cardless trial.
 * 4. Otherwise none, with the reason taken from the school's state.
 *
 * Every successful billing read is cached on the school (`last_plan`), for
 * callers to fall back on while billing is `unknown`.
 */
export async function schoolPlan(
  deps: { db: AppDb; billing: Billing; mode: "cloud" | "oss"; clock: Clock },
  schoolId: string,
): Promise<SchoolPlan> {
  if (deps.mode === "oss") return { kind: "oss" };
  const [school] = await deps.db
    .select({
      status: schema.schools.status,
      lastPlan: schema.schools.lastPlan,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!school) return { kind: "none", reason: "expired" };

  let state: Awaited<ReturnType<Billing["commercialState"]>>;
  try {
    state = await deps.billing.commercialState(schoolId);
  } catch {
    return { kind: "unknown" };
  }
  const { activePaidPlan, subscriptionStatus } = state;
  const now = deps.clock.now();

  let plan: SchoolPlan;
  if (
    (activePaidPlan === "pro" || activePaidPlan === "business") &&
    isCheckoutTrial(state, now)
  ) {
    plan = {
      kind: "trial",
      plan: activePaidPlan,
      source: "checkout",
      // Past its end only while the first charge is retried, with no set end.
      endsAt:
        state.providerTrialEndsAt && state.providerTrialEndsAt > now
          ? state.providerTrialEndsAt
          : null,
    };
  } else if (activePaidPlan === "pro" || activePaidPlan === "business") {
    plan = {
      kind: "paid",
      plan: activePaidPlan,
      status: subscriptionStatus ?? "active",
    };
  } else {
    const [trial] = await deps.db
      .select({ endsAt: schema.schoolTrials.endsAt })
      .from(schema.schoolTrials)
      .where(
        and(
          eq(schema.schoolTrials.schoolId, schoolId),
          isNull(schema.schoolTrials.endedAt),
          gt(schema.schoolTrials.endsAt, now),
        ),
      )
      .limit(1);
    plan = trial
      ? { kind: "trial", plan: "business", source: "courselit", endsAt: trial.endsAt }
      : {
          kind: "none",
          reason:
            school.status === "pending_checkout" || school.status === "imported"
              ? school.status
              : "expired",
        };
  }

  const stored = JSON.stringify(plan);
  if (JSON.stringify(school.lastPlan) !== stored) {
    await deps.db
      .update(schema.schools)
      .set({ lastPlan: JSON.parse(stored), lastPlanAt: deps.clock.now() })
      .where(eq(schema.schools.id, schoolId));
  }
  return plan;
}

/**
 * The plan to act on: the live one, or the last one billing confirmed when
 * billing can't be read. Feature checks use it; limit checks must not (they
 * refuse new usage on `unknown`).
 */
export function lastKnownPlan(plan: SchoolPlan, lastPlan: unknown): SchoolPlan {
  if (plan.kind !== "unknown") return plan;
  if (lastPlan && typeof lastPlan === "object" && "kind" in lastPlan) {
    const cached = lastPlan as SchoolPlan;
    if (cached.kind === "trial") {
      // Plans cached before checkout trials have no plan or source.
      return {
        kind: "trial",
        plan: cached.plan ?? "business",
        source: cached.source ?? "courselit",
        endsAt: cached.endsAt ? new Date(cached.endsAt) : null,
      };
    }
    return cached;
  }
  return plan;
}

/** Whether a plan includes a feature. `unknown` and `none` include nothing. */
export function planIncludesFeature(plan: SchoolPlan, feature: string): boolean {
  switch (plan.kind) {
    case "oss":
      return true;
    case "paid":
      return PLAN_FEATURES[plan.plan].includes(feature);
    case "trial":
      return trialFeatures(plan.plan ?? "business").includes(feature);
    case "none":
    case "unknown":
      return false;
  }
}
