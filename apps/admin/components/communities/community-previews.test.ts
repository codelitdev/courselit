import { describe, expect, it } from "bun:test";
import { joinCaption, previewTrialDays, trialNote } from "./community-previews";
import type { StorefrontPlan } from "./community-shared";

const plan = (overrides: Partial<StorefrontPlan> = {}) =>
  ({
    id: "pln_1",
    name: "Monthly",
    kind: "subscription",
    amountMinor: 1500,
    billingInterval: "month",
    status: "active",
    isDefault: true,
    trialDays: 7,
    trialIssue: null,
    ...overrides,
  }) as StorefrontPlan;

describe("sales page preview of a free trial", () => {
  it("offers the trial as the sales page does", () => {
    expect(previewTrialDays(plan(), true)).toBe(7);
    expect(joinCaption(plan(), "USD", true)).toBe("Start free trial");
    expect(trialNote(plan(), true)).toBe("Free for 7 days, then billed monthly. Cancel any time.");
    expect(trialNote(plan({ trialDays: 1, billingInterval: "year" }), true)).toBe(
      "Free for 1 day, then billed yearly. Cancel any time.",
    );
  });

  it("shows the plain price when checkout drops the trial", () => {
    for (const [p, autoAccept] of [
      [plan(), false],
      [plan({ trialIssue: "This community approves new members." }), true],
      [plan({ trialDays: null }), true],
    ] as const) {
      expect(previewTrialDays(p, autoAccept)).toBeNull();
      expect(trialNote(p, autoAccept)).toBeNull();
      expect(joinCaption(p, "USD", autoAccept)).toBe("Join for $15 a month");
    }
  });
});
