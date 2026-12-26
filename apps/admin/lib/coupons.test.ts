import { describe, expect, it } from "bun:test";
import { couponFieldsOf, EMPTY_COUPON_FORM, formToBody } from "./coupons";

describe("formToBody (#1102)", () => {
  it("reports every problem at once, keyed by field", () => {
    const checked = formToBody(
      { ...EMPTY_COUPON_FORM, code: "qa claude", discountType: "percent", percentOff: "150" },
      "USD",
    );
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.errors).toMatchObject({
      code: "Use 3 to 40 letters, digits, - or _ for the code.",
      value: "Enter a whole percentage from 1 to 100.",
    });
    expect(checked.error).toBe(checked.errors.code!);
  });

  it("builds the body for a valid form", () => {
    const checked = formToBody(
      { ...EMPTY_COUPON_FORM, code: "LAUNCH20", discountType: "percent", percentOff: "20" },
      "USD",
    );
    expect(checked.ok && checked.body).toMatchObject({ code: "LAUNCH20", percentOff: 20 });
  });

  it("refuses an amount too large to store (#1389)", () => {
    const form = { ...EMPTY_COUPON_FORM, code: "LAUNCH20", discountType: "fixed" as const };
    for (const amountOff of ["10000000000", "1e20"]) {
      const checked = formToBody({ ...form, amountOff }, "IDR");
      expect(!checked.ok && checked.errors.value).toContain("too large");
    }
    const most = formToBody({ ...form, amountOff: "9999999999.99" }, "IDR");
    expect(most.ok && most.body.amountOffMinor).toBe(999_999_999_999);
  });

  it("refuses a new code that has already ended, but lets an existing one end", () => {
    const form = {
      ...EMPTY_COUPON_FORM,
      code: "LAUNCH20",
      percentOff: "20",
      endsAt: "2026-03-10T15:00",
    };
    const later = new Date("2026-04-01T00:00:00.000Z");
    const earlier = new Date("2026-03-01T00:00:00.000Z");
    const expired = formToBody(form, "USD", { creating: true, now: later });
    expect(!expired.ok && expired.errors).toEqual({
      endsAt: "The end date has already passed.",
    });
    expect(formToBody(form, "USD", { creating: true, now: earlier }).ok).toBe(true);
    expect(formToBody(form, "USD", { creating: false, now: later }).ok).toBe(true);
  });
});

describe("couponFieldsOf", () => {
  it("maps an edit to the fields whose errors it clears", () => {
    expect(couponFieldsOf({ code: "A" })).toEqual(["code"]);
    expect(couponFieldsOf({ percentOff: "5" })).toEqual(["value"]);
    expect(couponFieldsOf({ discountType: "fixed" })).toEqual(["value"]);
    expect(couponFieldsOf({ maxRedemptionsPerCustomer: "1" })).toEqual(["limits"]);
    expect(couponFieldsOf({ startsAt: "" })).toEqual(["endsAt"]);
    expect(couponFieldsOf({ planIds: [] })).toEqual(["targets"]);
    expect(couponFieldsOf({ duration: "once" })).toEqual(["durationPayments"]);
    expect(couponFieldsOf({ status: "active" })).toEqual([]);
  });
});
