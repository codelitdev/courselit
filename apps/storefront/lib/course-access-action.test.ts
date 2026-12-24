import { describe, expect, it } from "bun:test";
import { courseAccessAction, enrollmentNeedsCheckout } from "./course-access-action";

const course = { kind: "course" as const, enrolled: false, plans: [] };

describe("courseAccessAction", () => {
  it("offers nothing while the product is loading or unavailable", () => {
    expect(courseAccessAction(null, null)).toBe("none");
  });

  it("offers nothing in a preview or to an enrolled learner", () => {
    expect(courseAccessAction(course, "tok")).toBe("none");
    expect(courseAccessAction({ ...course, enrolled: true, plans: [{}] }, null)).toBe(
      "none",
    );
  });

  it("lists the plans when the product has any", () => {
    expect(courseAccessAction({ ...course, plans: [{}] }, null)).toBe("plans");
    expect(courseAccessAction({ ...course, kind: "download", plans: [{}] }, null)).toBe(
      "plans",
    );
  });

  it("offers free enrollment in a course without plans, never in a download", () => {
    expect(courseAccessAction(course, null)).toBe("enroll");
    expect(courseAccessAction({ ...course, plans: undefined }, null)).toBe("enroll");
    expect(courseAccessAction({ ...course, kind: "download" }, null)).toBe("none");
  });
});

describe("enrollmentNeedsCheckout", () => {
  it("is true only when the product has to be bought", () => {
    const refused = (reason: string) => ({ code: "conflict", details: { reason } });
    expect(enrollmentNeedsCheckout(409, refused("checkout_required"))).toBe(true);
    expect(enrollmentNeedsCheckout(409, refused("membership_rejected"))).toBe(false);
    expect(enrollmentNeedsCheckout(500, null)).toBe(false);
  });
});
