import { describe, expect, it } from "bun:test";
import {
  isHostedDeployment,
  planPickerCopy,
  planPricesAvailable,
  resolveSetupEntry,
  schoolAlreadyLive,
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
    expect(schoolAlreadyLive({ onboardingStatus: "complete", onboardingStep: "plan" })).toBe(true);
    expect(schoolAlreadyLive({ onboardingStatus: "in_progress", onboardingStep: "live" })).toBe(true);
    expect(schoolAlreadyLive({ onboardingStatus: "in_progress", onboardingStep: "plan" })).toBe(false);
  });

  it("is not live while the school waits for a plan", () => {
    for (const schoolStatus of ["pending_checkout", "imported"]) {
      expect(
        schoolAlreadyLive({ onboardingStatus: "complete", onboardingStep: "live", schoolStatus }),
      ).toBe(false);
    }
    expect(
      schoolAlreadyLive({ onboardingStatus: "complete", onboardingStep: "live", schoolStatus: "active" }),
    ).toBe(true);
  });
});

describe("resolveSetupEntry", () => {
  it("opens the plan picker for a finished setup instead of bouncing to Overview (#1007)", () => {
    expect(
      resolveSetupEntry({ ...base, alreadyLive: true, onboardingStatus: "complete", choosePlan: true }),
    ).toEqual({ kind: "plan", mode: "manage" });
  });

  it("uses the manage picker for a live school whose setup is still open", () => {
    expect(resolveSetupEntry({ ...base, alreadyLive: true, choosePlan: true })).toEqual({
      kind: "plan",
      mode: "manage",
    });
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
      resolveSetupEntry({ ...base, alreadyLive: true, onboardingStatus: "complete", checkoutReturn: true }),
    ).toEqual({ kind: "billing" });
    expect(resolveSetupEntry({ ...base, alreadyLive: true, checkoutReturn: true })).toEqual({
      kind: "billing",
    });
  });

  it("confirms the onboarding checkout for a school going live", () => {
    expect(resolveSetupEntry({ ...base, checkoutReturn: true })).toEqual({
      kind: "checkout-return",
    });
  });

  it("sends finished setups without a plan request to the dashboard", () => {
    expect(resolveSetupEntry({ ...base, alreadyLive: true, onboardingStatus: "complete" })).toEqual({
      kind: "dashboard",
    });
    expect(resolveSetupEntry({ ...base, onboardingStatus: "complete" })).toEqual({
      kind: "dashboard",
    });
  });

  it("resumes an unfinished setup", () => {
    expect(resolveSetupEntry(base)).toEqual({ kind: "resume" });
    expect(resolveSetupEntry({ ...base, alreadyLive: true })).toEqual({ kind: "resume" });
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
    expect(isHostedDeployment({ catalogRevision: 3, checkoutAvailable: true })).toBe(true);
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

describe("planPickerCopy", () => {
  it("keeps the go-live wording and setup rows during onboarding", () => {
    const copy = planPickerCopy({ mode: "onboarding", schoolName: "M4" });
    expect(copy.title).toBe("Pick a plan to go live");
    expect(copy.badge).toEqual({ tone: "wait", label: "Not live yet" });
    expect(copy.showSetupSummary).toBe(true);
    expect(copy.leaveLabel).toBe("Finish later");
  });

  it("says a live school is live and drops onboarding-only rows", () => {
    const copy = planPickerCopy({ mode: "manage", schoolName: "M4", schoolStatus: "active" });
    expect(copy.title).toBe("Choose your plan");
    expect(copy.sub).toContain("M4 is live");
    expect(copy.badge).toEqual({ tone: "ok", label: "Live" });
    expect(copy.showSetupSummary).toBe(false);
    expect(copy.leaveLabel).toBe("Back to billing");
    expect(`${copy.title} ${copy.sub} ${copy.hint} ${copy.checkoutSub}`).not.toMatch(
      /not live|goes live|hidden until/i,
    );
  });

  it("calls out a read-only school", () => {
    const copy = planPickerCopy({ mode: "manage", schoolName: "M4", schoolStatus: "read_only" });
    expect(copy.badge).toEqual({ tone: "wait", label: "Read-only" });
    expect(copy.sub).toContain("read-only");
  });
});
