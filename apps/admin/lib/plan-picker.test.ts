import { describe, expect, it } from "bun:test";
import {
  afterBrandStep,
  catalogTrialDays,
  checkoutConfirmation,
  isHostedDeployment,
  planPickerCopy,
  planPricesAvailable,
  planStepSettled,
  resolveSetupEntry,
  schoolAlreadyLive,
  schoolGoesLive,
  siteSwitchingOn,
} from "./plan-picker";

const base = {
  isOwner: true,
  billingRequired: true,
  alreadyLive: false,
  onboardingStatus: "in_progress" as const,
  choosePlan: false,
  checkoutReturn: false,
};

describe("schoolAlreadyLive", () => {
  it("counts a finished setup or one on the You're live step", () => {
    expect(
      schoolAlreadyLive({ onboardingStatus: "complete", onboardingStep: "plan" }),
    ).toBe(true);
    expect(
      schoolAlreadyLive({ onboardingStatus: "in_progress", onboardingStep: "live" }),
    ).toBe(true);
    expect(
      schoolAlreadyLive({ onboardingStatus: "in_progress", onboardingStep: "plan" }),
    ).toBe(false);
  });

  it("is not live while the school waits for a plan", () => {
    for (const schoolStatus of ["pending_checkout", "imported"]) {
      expect(
        schoolAlreadyLive({
          onboardingStatus: "complete",
          onboardingStep: "live",
          schoolStatus,
        }),
      ).toBe(false);
    }
    expect(
      schoolAlreadyLive({
        onboardingStatus: "complete",
        onboardingStep: "live",
        schoolStatus: "active",
      }),
    ).toBe(true);
  });
});

describe("planStepSettled", () => {
  const trial = { required: true, entitled: true };
  it("settles the plan step of a school that is online anyway (#1007)", () => {
    expect(
      planStepSettled({
        onboardingStep: "plan",
        billing: trial,
        schoolStatus: "active",
      }),
    ).toBe(true);
    expect(
      planStepSettled({
        onboardingStep: "plan",
        billing: { required: false, entitled: false },
      }),
    ).toBe(true);
  });

  it("keeps the plan step while the school waits for a plan", () => {
    expect(
      planStepSettled({
        onboardingStep: "plan",
        billing: { required: true, entitled: false },
        schoolStatus: "pending_checkout",
      }),
    ).toBe(false);
    expect(
      planStepSettled({
        onboardingStep: "plan",
        billing: trial,
        schoolStatus: "suspended",
      }),
    ).toBe(false);
  });

  it("keeps the plan step when billing is unknown", () => {
    expect(
      planStepSettled({
        onboardingStep: "plan",
        billing: null,
        schoolStatus: "active",
      }),
    ).toBe(false);
    expect(planStepSettled({ onboardingStep: "plan", billing: undefined })).toBe(false);
  });

  it("only concerns the plan step", () => {
    for (const onboardingStep of ["offer", "build", "brand", "live"]) {
      expect(
        planStepSettled({ onboardingStep, billing: trial, schoolStatus: "active" }),
      ).toBe(false);
    }
  });
});

describe("resolveSetupEntry", () => {
  it("opens the plan picker for a finished setup instead of bouncing to Overview (#1007)", () => {
    expect(
      resolveSetupEntry({
        ...base,
        alreadyLive: true,
        onboardingStatus: "complete",
        choosePlan: true,
      }),
    ).toEqual({ kind: "plan", mode: "manage" });
  });

  it("uses the manage picker for a live school whose setup is still open", () => {
    expect(resolveSetupEntry({ ...base, alreadyLive: true, choosePlan: true })).toEqual(
      {
        kind: "plan",
        mode: "manage",
      },
    );
  });

  it("keeps the onboarding plan step for a school that isn't live", () => {
    expect(resolveSetupEntry({ ...base, choosePlan: true })).toEqual({
      kind: "plan",
      mode: "onboarding",
    });
    expect(
      resolveSetupEntry({ ...base, onboardingStatus: "complete", choosePlan: true }),
    ).toEqual({ kind: "plan", mode: "onboarding" });
  });

  it("sends a live school back from checkout to Billing, never through going live again", () => {
    expect(
      resolveSetupEntry({
        ...base,
        alreadyLive: true,
        onboardingStatus: "complete",
        checkoutReturn: true,
      }),
    ).toEqual({ kind: "billing" });
    expect(
      resolveSetupEntry({ ...base, alreadyLive: true, checkoutReturn: true }),
    ).toEqual({
      kind: "billing",
    });
  });

  it("confirms the onboarding checkout for a school going live", () => {
    expect(resolveSetupEntry({ ...base, checkoutReturn: true })).toEqual({
      kind: "checkout-return",
    });
  });

  it("sends finished setups without a plan request to the dashboard", () => {
    expect(
      resolveSetupEntry({ ...base, alreadyLive: true, onboardingStatus: "complete" }),
    ).toEqual({
      kind: "dashboard",
    });
    expect(resolveSetupEntry({ ...base, onboardingStatus: "complete" })).toEqual({
      kind: "dashboard",
    });
  });

  it("resumes an unfinished setup", () => {
    expect(resolveSetupEntry(base)).toEqual({ kind: "resume" });
    expect(resolveSetupEntry({ ...base, alreadyLive: true })).toEqual({
      kind: "resume",
    });
  });

  it("sends a live school left on the plan step to the dashboard (#1007)", () => {
    expect(resolveSetupEntry({ ...base, planSettled: true })).toEqual({
      kind: "dashboard",
    });
  });

  it("opens the plan-only picker for a school whose plan step is settled (#1007)", () => {
    expect(resolveSetupEntry({ ...base, planSettled: true, choosePlan: true })).toEqual(
      { kind: "plan", mode: "manage" },
    );
    expect(
      resolveSetupEntry({
        ...base,
        planSettled: true,
        choosePlan: true,
        billingRequired: false,
      }),
    ).toEqual({ kind: "dashboard" });
  });

  it("still confirms a paid onboarding checkout that settled the plan step", () => {
    // The paid plan makes the school online before it returns; it must still
    // go live.
    expect(
      resolveSetupEntry({ ...base, planSettled: true, checkoutReturn: true }),
    ).toEqual({ kind: "checkout-return" });
    // Only this school's settled setup counts.
    expect(
      resolveSetupEntry({ ...base, checkoutReturn: true, managedCheckout: true }),
    ).toEqual({ kind: "checkout-return" });
  });

  it("sends a checkout from the plan-only picker back to Billing", () => {
    expect(
      resolveSetupEntry({
        ...base,
        planSettled: true,
        checkoutReturn: true,
        managedCheckout: true,
      }),
    ).toEqual({ kind: "billing" });
  });

  it("has no plan picker without hosted billing", () => {
    expect(
      resolveSetupEntry({ ...base, billingRequired: false, choosePlan: true }),
    ).toEqual({ kind: "resume" });
    expect(
      resolveSetupEntry({
        ...base,
        billingRequired: false,
        alreadyLive: true,
        onboardingStatus: "complete",
        choosePlan: true,
      }),
    ).toEqual({ kind: "dashboard" });
  });

  it("never opens the wizard for team members", () => {
    expect(resolveSetupEntry({ ...base, isOwner: false, choosePlan: true })).toEqual({
      kind: "dashboard",
    });
  });
});

describe("isHostedDeployment", () => {
  const unverified = { catalogRevision: null, checkoutAvailable: false };
  it("reads an unverified catalog as hosted when the school's billing says so", () => {
    expect(isHostedDeployment(unverified, true)).toBe(true);
    expect(isHostedDeployment(unverified, false)).toBe(false);
  });

  it("falls back to the catalog's shape without a school", () => {
    expect(isHostedDeployment(unverified)).toBe(false);
    expect(isHostedDeployment({ catalogRevision: 3, checkoutAvailable: true })).toBe(
      true,
    );
    expect(isHostedDeployment(null)).toBe(true);
  });
});

describe("planPricesAvailable", () => {
  it("needs checkout and at least one offer", () => {
    expect(planPricesAvailable(null)).toBe(false);
    expect(planPricesAvailable({ checkoutAvailable: false, offers: [] })).toBe(false);
    expect(planPricesAvailable({ checkoutAvailable: true, offers: [] })).toBe(false);
    expect(planPricesAvailable({ checkoutAvailable: false, offers: [{}] })).toBe(false);
    expect(planPricesAvailable({ checkoutAvailable: true, offers: [{}] })).toBe(true);
  });
});

describe("catalogTrialDays", () => {
  it("is the longest offer trial, or 0 without a catalog", () => {
    expect(catalogTrialDays({ offers: [{ trialDays: 14 }, { trialDays: 14 }] })).toBe(
      14,
    );
    expect(catalogTrialDays({ offers: [{ trialDays: 0 }] })).toBe(0);
    expect(catalogTrialDays({ offers: [] })).toBe(0);
    expect(catalogTrialDays(null)).toBe(0);
  });
});

describe("planPickerCopy", () => {
  it("offers the free trial during onboarding when the checkout includes one", () => {
    const copy = planPickerCopy({
      mode: "onboarding",
      schoolName: "M4",
      trialDays: 14,
    });
    expect(copy.title).toBe("Start your 14-day free trial");
    expect(copy.hint).toContain(
      "Your first payment is taken when the 14-day trial ends",
    );
    expect(copy.checkoutSub).toContain(
      "Nothing is charged until your 14-day trial ends",
    );
    expect(copy.badge).toEqual({ tone: "wait", label: "Not live yet" });
  });

  it("mentions the trial on the manage picker too", () => {
    const copy = planPickerCopy({ mode: "manage", schoolName: "M4", trialDays: 14 });
    expect(copy.hint).toContain("14-day free trial");
    expect(planPickerCopy({ mode: "manage", schoolName: "M4" }).hint).not.toContain(
      "trial",
    );
  });

  it("keeps the go-live wording and setup rows during onboarding", () => {
    const copy = planPickerCopy({ mode: "onboarding", schoolName: "M4" });
    expect(copy.title).toBe("Pick a plan to go live");
    expect(copy.badge).toEqual({ tone: "wait", label: "Not live yet" });
    expect(copy.leaveLabel).toBe("Finish later");
  });

  it("says a live school is live and drops onboarding-only rows", () => {
    const copy = planPickerCopy({
      mode: "manage",
      schoolName: "M4",
      schoolStatus: "active",
    });
    expect(copy.title).toBe("Choose your plan");
    expect(copy.sub).toContain("M4 is live");
    expect(copy.badge).toEqual({ tone: "ok", label: "Live" });
    expect(copy.leaveLabel).toBe("Back to billing");
    expect(`${copy.title} ${copy.sub} ${copy.hint} ${copy.checkoutSub}`).not.toMatch(
      /not live|goes live|hidden until/i,
    );
  });

  it("calls out a read-only school", () => {
    const copy = planPickerCopy({
      mode: "manage",
      schoolName: "M4",
      schoolStatus: "read_only",
    });
    expect(copy.badge).toEqual({ tone: "wait", label: "Read-only" });
    expect(copy.sub).toContain("read-only");
  });
});

describe("schoolGoesLive", () => {
  it("is offline while an additional school waits for its plan", () => {
    // A second school gets no trial: pending_checkout, not entitled.
    expect(
      schoolGoesLive({
        billing: { required: true, entitled: false },
        schoolStatus: "pending_checkout",
      }),
    ).toBe(false);
    expect(schoolGoesLive({ billing: { required: true, entitled: false } })).toBe(
      false,
    );
  });

  it("is live on a trial or a paid plan, or without CourseLit plans", () => {
    expect(
      schoolGoesLive({
        billing: { required: true, entitled: true },
        schoolStatus: "active",
      }),
    ).toBe(true);
    // Paid moments ago: the lifecycle job hasn't activated the school yet.
    expect(
      schoolGoesLive({
        billing: { required: true, entitled: true },
        schoolStatus: "pending_checkout",
      }),
    ).toBe(true);
    expect(schoolGoesLive({ billing: { required: false, entitled: false } })).toBe(
      true,
    );
  });

  it("falls back on the school status when billing is unknown", () => {
    expect(schoolGoesLive({ billing: null, schoolStatus: "pending_checkout" })).toBe(
      false,
    );
    expect(schoolGoesLive({ billing: null, schoolStatus: "imported" })).toBe(false);
    expect(schoolGoesLive({ billing: null, schoolStatus: "active" })).toBe(true);
    expect(schoolGoesLive({ billing: null })).toBe(true);
  });

  it("never calls a suspended school live", () => {
    expect(
      schoolGoesLive({
        billing: { required: true, entitled: true },
        schoolStatus: "suspended",
      }),
    ).toBe(false);
  });
});

describe("siteSwitchingOn", () => {
  it("is on its way while a paid school waits to be activated", () => {
    expect(siteSwitchingOn({ online: true, schoolStatus: "pending_checkout" })).toBe(
      true,
    );
    expect(siteSwitchingOn({ online: true, schoolStatus: "imported" })).toBe(true);
  });

  it("is over once the school is active, and never starts without a plan", () => {
    expect(siteSwitchingOn({ online: true, schoolStatus: "active" })).toBe(false);
    expect(siteSwitchingOn({ online: true })).toBe(false);
    expect(siteSwitchingOn({ online: false, schoolStatus: "pending_checkout" })).toBe(
      false,
    );
  });
});

describe("afterBrandStep", () => {
  const unpaid = { required: true, entitled: false };

  it("asks an uncovered school to pick a plan, even when the catalog looked self-hosted", () => {
    expect(
      afterBrandStep({ billing: unpaid, hosted: false, checkoutAvailable: true }),
    ).toEqual({
      kind: "plan",
    });
  });

  it("ends offline when checkout can't start", () => {
    expect(
      afterBrandStep({ billing: unpaid, hosted: false, checkoutAvailable: false }),
    ).toEqual({
      kind: "offline",
    });
    expect(
      afterBrandStep({ billing: null, hosted: true, checkoutAvailable: false }),
    ).toEqual({
      kind: "offline",
    });
  });

  it("goes live when a trial, plan or self-hosting covers the school", () => {
    expect(
      afterBrandStep({
        billing: { required: true, entitled: true },
        hosted: true,
        checkoutAvailable: true,
      }),
    ).toEqual({ kind: "live" });
    expect(
      afterBrandStep({
        billing: { required: false, entitled: false },
        hosted: true,
        checkoutAvailable: false,
      }),
    ).toEqual({ kind: "live" });
    expect(
      afterBrandStep({ billing: null, hosted: false, checkoutAvailable: false }),
    ).toEqual({
      kind: "live",
    });
  });

  it("opens the plan step when billing can't be read on a hosted deployment", () => {
    expect(
      afterBrandStep({ billing: null, hosted: true, checkoutAvailable: true }),
    ).toEqual({
      kind: "plan",
    });
  });
});

describe("checkoutConfirmation", () => {
  it("says a checkout trial charged nothing yet, and when it will", () => {
    const note = checkoutConfirmation({
      planSummary: "Pro plan, billed monthly",
      schoolName: "M4",
      trialEndsAt: "2026-12-28T15:30:00.000Z",
    });
    expect(note.title).toBe("Free trial started.");
    expect(note.text).toStartWith("Pro plan, billed monthly for M4. Your first payment is on ");
    expect(note.text).toContain("2026");
  });

  it("confirms the payment of a checkout without a trial", () => {
    expect(
      checkoutConfirmation({ planSummary: "Pro plan, billed monthly", schoolName: "M4", trialEndsAt: null }),
    ).toEqual({ title: "Payment confirmed.", text: "Pro plan, billed monthly for M4." });
  });
});
