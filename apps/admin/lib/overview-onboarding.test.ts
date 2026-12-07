import { describe, expect, it } from "bun:test";
import {
  CHECKLIST_KEYS,
  checklistItemHref,
} from "@/components/onboarding/checklist/checklist-model";
import { overviewNextStep, trialBadge, trialDaysLeft } from "./overview-onboarding";

const allTodo = CHECKLIST_KEYS.map((key) => ({ key, done: false }));
const doneExcept = (...todo: string[]) =>
  CHECKLIST_KEYS.map((key) => ({ key, done: !todo.includes(key) }));

describe("overviewNextStep", () => {
  it("leads a new school with connecting payments", () => {
    const next = overviewNextStep({ checklistHidden: false, checklist: allTodo });
    expect(next?.item.key).toBe("pay");
    expect(next?.item.title).toBe("Connect payments");
    expect(next?.item.cta).toBe("Connect payments");
    expect(next?.progress).toEqual({ doneCount: 0, total: 10, percent: 0 });
  });

  it("picks the first step not done, in checklist order", () => {
    const next = overviewNextStep({
      checklistHidden: false,
      checklist: doneExcept("learners", "team"),
    });
    expect(next?.item.key).toBe("learners");
    expect(next?.progress.doneCount).toBe(8);
  });

  it("is hidden once every step is done", () => {
    expect(overviewNextStep({ checklistHidden: false, checklist: doneExcept() })).toBeNull();
  });

  it("respects a hidden checklist", () => {
    expect(overviewNextStep({ checklistHidden: true, checklist: allTodo })).toBeNull();
  });

  it("shows nothing before the state loads", () => {
    expect(overviewNextStep(null)).toBeNull();
  });
});

describe("trialDaysLeft", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("counts whole days, rounding a part day up", () => {
    expect(trialDaysLeft("2026-12-21T12:00:00Z", now)).toBe(14);
    expect(trialDaysLeft("2026-12-21T12:00:01Z", now)).toBe(15);
  });

  it("reads 1 on the last day", () => {
    expect(trialDaysLeft("2026-12-08T12:00:00Z", now)).toBe(1);
    expect(trialDaysLeft("2026-12-07T12:00:01Z", now)).toBe(1);
  });

  it("is null once the trial ended or without one", () => {
    expect(trialDaysLeft("2026-12-07T12:00:00Z", now)).toBeNull();
    expect(trialDaysLeft("2026-12-01T00:00:00Z", now)).toBeNull();
    expect(trialDaysLeft(null, now)).toBeNull();
    expect(trialDaysLeft(undefined, now)).toBeNull();
    expect(trialDaysLeft("not a date", now)).toBeNull();
  });
});

describe("trialBadge", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("says how many days are left", () => {
    expect(trialBadge("2026-12-19T12:00:00Z", now)).toBe("12 days left in your trial");
    expect(trialBadge("2026-12-09T12:00:00Z", now)).toBe("2 days left in your trial");
  });

  it("calls out the last day", () => {
    expect(trialBadge("2026-12-08T06:00:00Z", now)).toBe("Last day of your trial");
  });

  it("is hidden when not trialing or expired", () => {
    expect(trialBadge(null, now)).toBeNull();
    expect(trialBadge("2026-12-06T12:00:00Z", now)).toBeNull();
  });
});

describe("checklistItemHref", () => {
  it("sends the next step's button to the right admin page", () => {
    expect(checklistItemHref("pay")).toBe("/settings?tab=payment");
    expect(checklistItemHref("mail")).toBe("/marketing/settings");
    expect(checklistItemHref("learners")).toBe("/contacts");
    expect(checklistItemHref("course")).toBe("/products/new");
  });

  it("leaves website pages to the page-editor lookup", () => {
    expect(checklistItemHref("legal")).toBeNull();
    expect(checklistItemHref("home")).toBeNull();
  });

  it("covers every item", () => {
    for (const key of CHECKLIST_KEYS) {
      if (key === "legal" || key === "home") continue;
      expect(checklistItemHref(key)).toStartWith("/");
    }
  });
});
