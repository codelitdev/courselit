import { describe, expect, it } from "bun:test";
import { onSchoolTrial, planScheduleLine, planSummary } from "./school-plan-summary";

const paid = { plan: "pro" as const, status: "active", courseLitTrial: false };
const checkoutTrial = {
  plan: "pro" as const,
  status: "trialing",
  courseLitTrial: false,
};
const cardless = {
  plan: "business" as const,
  status: "trialing",
  courseLitTrial: true,
};

describe("school plan summary", () => {
  it("counts both kinds of trial as a trial", () => {
    expect(onSchoolTrial(checkoutTrial)).toBe(true);
    expect(onSchoolTrial(cardless)).toBe(true);
    expect(onSchoolTrial(paid)).toBe(false);
  });

  it("says when a checkout trial is billed and what waits for the first payment", () => {
    expect(planSummary(checkoutTrial, "$29.00 / month", "January 15, 2027")).toBe(
      "Free trial until January 15, 2027, then $29.00 / month. Removing CourseLit branding, public custom code and the plan's full email and storage allowances start with your first payment.",
    );
    expect(planScheduleLine(checkoutTrial, "January 15, 2027", null)).toContain(
      "Your first payment is taken then",
    );
  });

  it("keeps the cardless trial and paid plan wording", () => {
    expect(planSummary(cardless, null, "January 15, 2027")).toContain(
      "every Business feature",
    );
    expect(planScheduleLine(cardless, "January 15, 2027", null)).toBe(
      "Your free trial ends on January 15, 2027.",
    );
    expect(planSummary(paid, "$29.00 / month", null)).toBe(
      "$29.00 / month. Billed through your CourseLit account.",
    );
    expect(planScheduleLine(paid, null, "February 1, 2027")).toBe(
      "Renews on February 1, 2027.",
    );
  });
});
