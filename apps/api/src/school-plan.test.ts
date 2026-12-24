import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import {
  isCheckoutTrial,
  lastKnownPlan,
  planIncludesFeature,
  type SchoolPlan,
  schoolPlan,
  TRIAL,
  trialFeatures,
} from "./school-plan.js";
import { planIncludesFeatureOrThrow, schoolHasFeature } from "./plan-features.js";
import { seedWorld } from "./seed.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");
const DAY = 86_400_000;

async function setup(billingMode: "cloud" | "oss" = "cloud") {
  const clock = freezeRuntimeClock(NOW);
  const runtime = await createPgliteRuntime({ clock, billingMode });
  const world = await seedWorld(runtime, clock);
  const deps = {
    db: runtime.db,
    billing: runtime.billing.billing,
    mode: billingMode,
    clock,
  };
  return { runtime, world, clock, deps };
}

async function addTrial(
  runtime: Awaited<ReturnType<typeof setup>>["runtime"],
  schoolId: string,
  endsAt: Date,
  endedAt: Date | null = null,
) {
  await runtime.db.insert(schema.schoolTrials).values({
    id: uuidv7(runtime.clock),
    userId: `user_${schoolId}`,
    normalizedEmail: `${schoolId}@example.com`,
    schoolId,
    startedAt: new Date(endsAt.getTime() - 14 * DAY),
    endsAt,
    endedAt,
    endReason: endedAt ? "purchased" : null,
  });
}

describe("schoolPlan", () => {
  it("is oss in oss mode", async () => {
    const { runtime, world, deps } = await setup("oss");
    expect(await schoolPlan(deps, world.schoolA.id)).toEqual({ kind: "oss" });
    await runtime.close();
  });

  it("reads the entitled paid plan", async () => {
    const { runtime, world, deps } = await setup();
    expect(await schoolPlan(deps, world.schoolA.id)).toMatchObject({
      kind: "paid",
      plan: "pro",
    });
    await runtime.close();
  });

  it("puts a paid plan ahead of a trial that is still running (S18)", async () => {
    const { runtime, world, deps } = await setup();
    await addTrial(runtime, world.schoolA.id, new Date(NOW.getTime() + 10 * DAY));
    expect((await schoolPlan(deps, world.schoolA.id)).kind).toBe("paid");
    await runtime.close();
  });

  it("is a trial while one is running and nothing is paid", async () => {
    const { runtime, world, deps } = await setup();
    const endsAt = new Date(NOW.getTime() + 10 * DAY);
    await addTrial(runtime, world.schoolB.id, endsAt);
    expect(await schoolPlan(deps, world.schoolB.id)).toEqual({
      kind: "trial",
      plan: "business",
      source: "courselit",
      endsAt,
    });
    await runtime.close();
  });

  it("is expired once the trial has ended or was closed", async () => {
    const { runtime, world, deps } = await setup();
    await addTrial(runtime, world.schoolB.id, new Date(NOW.getTime() - DAY));
    expect(await schoolPlan(deps, world.schoolB.id)).toEqual({
      kind: "none",
      reason: "expired",
    });
    await runtime.close();
  });

  it("is never a trial for a school with no trial record (S15)", async () => {
    const { runtime, world, deps } = await setup();
    expect(await schoolPlan(deps, world.schoolB.id)).toEqual({
      kind: "none",
      reason: "expired",
    });
    await runtime.close();
  });

  it.each(["pending_checkout", "imported"] as const)(
    "gives the %s reason for a school waiting on its first checkout",
    async (status) => {
      const { runtime, world, deps } = await setup();
      await runtime.db
        .update(schema.schools)
        .set({ status })
        .where(eq(schema.schools.id, world.schoolB.id));
      expect(await schoolPlan(deps, world.schoolB.id)).toEqual({
        kind: "none",
        reason: status,
      });
      await runtime.close();
    },
  );

  it("is unknown when billing can't be read, and keeps the last plan billing confirmed (S23)", async () => {
    const { runtime, world, deps } = await setup();
    const confirmed = await schoolPlan(deps, world.schoolA.id);
    const [cached] = await runtime.db
      .select({
        lastPlan: schema.schools.lastPlan,
        lastPlanAt: schema.schools.lastPlanAt,
      })
      .from(schema.schools)
      .where(eq(schema.schools.id, world.schoolA.id));
    expect(cached!.lastPlan).toEqual(confirmed);
    expect(cached!.lastPlanAt).toEqual(NOW);

    const failing = {
      ...deps,
      billing: {
        commercialState: async () => {
          throw new Error("billing down");
        },
      },
    };
    const live = await schoolPlan(failing, world.schoolA.id);
    expect(live).toEqual({ kind: "unknown" });
    expect(lastKnownPlan(live, cached!.lastPlan)).toEqual(confirmed);
    await runtime.close();
  });
});

describe("planIncludesFeature", () => {
  const paid = (plan: "pro" | "business"): SchoolPlan => ({
    kind: "paid",
    plan,
    status: "active",
  });
  const trial: SchoolPlan = {
    kind: "trial",
    plan: "business",
    source: "courselit",
    endsAt: NOW,
  };

  it("follows the plan matrix", () => {
    expect(planIncludesFeature(paid("pro"), "remove_branding")).toBe(true);
    expect(planIncludesFeature(paid("pro"), "learner_sso")).toBe(false);
    expect(planIncludesFeature(paid("business"), "learner_sso")).toBe(true);
    expect(planIncludesFeature(paid("business"), "audit_log")).toBe(true);
    expect(planIncludesFeature({ kind: "oss" }, "anything")).toBe(true);
  });

  it("gives a trial Business features except removing branding and public code injection", () => {
    expect(planIncludesFeature(trial, "learner_sso")).toBe(true);
    expect(planIncludesFeature(trial, "scorm")).toBe(true);
    expect(planIncludesFeature(trial, "remove_branding")).toBe(false);
    expect(planIncludesFeature(trial, "code_injection")).toBe(false);
    // The trial's limits are deployment settings (plan-limits-config.ts).
    expect(TRIAL.features).not.toContain("remove_branding");
  });

  it("gives nothing to no plan or an unknown one", () => {
    expect(
      planIncludesFeature({ kind: "none", reason: "expired" }, "remove_branding"),
    ).toBe(false);
    expect(planIncludesFeature({ kind: "unknown" }, "learner_sso")).toBe(false);
  });
});

describe("checkout trials", () => {
  const stubState = (
    plan: "pro" | "business",
    status: string,
    trialEndsAt: Date | null,
    paidThroughAt: Date | null = trialEndsAt,
  ) => ({
    activePaidPlan: plan,
    subscriptionStatus: status,
    providerTrialEndsAt: trialEndsAt,
    paidThroughAt,
  });

  it.each([
    // A cancelled trial runs to its end; `active` means it was charged early.
    ["trialing", 5, 5, true],
    ["cancelled", 5, 5, true],
    ["past_due", 5, 5, true],
    ["active", 5, 30, false],
    // Past its end: waiting for the first charge, or that charge failed.
    ["trialing", -1, -1, false],
    ["past_due", -1, -1, true],
    ["past_due", -1, -0.5, true],
    ["active", -1, 29, false],
    // A renewal that failed after an earlier charge went through.
    ["past_due", -31, -1, false],
    ["past_due", -1, null, false],
  ] as const)(
    "%s, trial end in %p days, paid through %p: on trial is %p",
    (status, trialEnd, paidThrough, expected) => {
      const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);
      expect(
        isCheckoutTrial(
          stubState(
            "pro",
            status,
            inDays(trialEnd),
            paidThrough === null ? null : inDays(paidThrough),
          ),
          NOW,
        ),
      ).toBe(expected);
    },
  );

  it("keeps a school on its trial, with no end, while the first charge is retried", async () => {
    const { runtime, world, deps } = await setup();
    const ended = new Date(NOW.getTime() - DAY);
    const billing = {
      commercialState: async () => stubState("business", "past_due", ended) as never,
    };
    expect(await schoolPlan({ ...deps, billing }, world.schoolB.id)).toEqual({
      kind: "trial",
      plan: "business",
      source: "checkout",
      endsAt: null,
    });
    await runtime.close();
  });

  it("reads a trialing subscription as a trial on its plan until the trial ends", async () => {
    const { runtime, world, deps } = await setup();
    const endsAt = new Date(NOW.getTime() + 14 * DAY);
    const billing = {
      commercialState: async () => stubState("pro", "trialing", endsAt) as never,
    };
    expect(await schoolPlan({ ...deps, billing }, world.schoolB.id)).toEqual({
      kind: "trial",
      plan: "pro",
      source: "checkout",
      endsAt,
    });
    // Past its end, a subscription still reported as trialing is waiting for
    // its first charge: it counts as paid.
    const later = {
      ...deps,
      billing,
      clock: freezeRuntimeClock(new Date(endsAt.getTime() + DAY)),
    };
    expect(await schoolPlan(later, world.schoolB.id)).toEqual({
      kind: "paid",
      plan: "pro",
      status: "trialing",
    });
    await runtime.close();
  });

  it("gives a trial its plan's features, minus removing branding and code injection", () => {
    const pro: SchoolPlan = {
      kind: "trial",
      plan: "pro",
      source: "checkout",
      endsAt: NOW,
    };
    const business: SchoolPlan = { ...pro, plan: "business" };
    expect(planIncludesFeature(pro, "learner_sso")).toBe(false);
    expect(planIncludesFeature(pro, "remove_branding")).toBe(false);
    expect(planIncludesFeature(pro, "code_injection")).toBe(false);
    expect(planIncludesFeature(business, "learner_sso")).toBe(true);
    expect(planIncludesFeature(business, "remove_branding")).toBe(false);
    expect(trialFeatures("pro")).toEqual([]);
  });

  it("revives a trial cached before checkout trials as the Business cardless trial", () => {
    expect(
      lastKnownPlan({ kind: "unknown" }, { kind: "trial", endsAt: NOW.toISOString() }),
    ).toEqual({
      kind: "trial",
      plan: "business",
      source: "courselit",
      endsAt: NOW,
    });
  });

  it("answers feature checks from the trial, not the paid plan billing reports", async () => {
    const endsAt = new Date(NOW.getTime() + 14 * DAY);
    const billing = (plan: "pro" | "business", status = "trialing") => ({
      commercialState: async () => stubState(plan, status, endsAt) as never,
      hasFeature: async () => true,
    });
    expect(
      await schoolHasFeature(
        billing("pro"),
        "school",
        "remove_branding",
        undefined,
        NOW,
      ),
    ).toBe(false);
    expect(
      await schoolHasFeature(
        billing("business"),
        "school",
        "learner_sso",
        undefined,
        NOW,
      ),
    ).toBe(true);
    expect(
      await schoolHasFeature(billing("pro"), "school", "learner_sso", undefined, NOW),
    ).toBe(false);
    expect(
      await planIncludesFeatureOrThrow(
        billing("pro"),
        "school",
        "code_injection",
        undefined,
        NOW,
      ),
    ).toBe(false);
    // Once it's active, the paid plan answers.
    expect(
      await schoolHasFeature(
        billing("pro", "active"),
        "school",
        "remove_branding",
        undefined,
        NOW,
      ),
    ).toBe(true);
  });
});
