import { describe, expect, it } from "bun:test";
import {
  couponErrorReason,
  couponFromParam,
  readCouponCookie,
} from "./checkout-coupon";

describe("checkout discount codes", () => {
  it("accepts only what can be a code from a link", () => {
    expect(couponFromParam(" launch20 ")).toBe("LAUNCH20");
    expect(couponFromParam("SPRING-SALE_2")).toBe("SPRING-SALE_2");
    expect(couponFromParam("<script>")).toBeNull();
    expect(couponFromParam("")).toBeNull();
    expect(couponFromParam(null)).toBeNull();
    expect(couponFromParam("x".repeat(41))).toBeNull();
  });

  it("reads the code a link left in the cookie", () => {
    expect(readCouponCookie("a=1; courselit_coupon=launch20; b=2")).toBe("LAUNCH20");
    expect(readCouponCookie("a=1")).toBeNull();
    expect(readCouponCookie("courselit_coupon=%ZZ")).toBeNull();
  });

  it("maps refusals to their message", () => {
    expect(
      couponErrorReason({ code: "conflict", details: { reason: "coupon_expired" } }),
    ).toBe("coupon_expired");
    expect(couponErrorReason({ code: "rate_limited" })).toBe("rate_limited");
    expect(
      couponErrorReason({ code: "conflict", details: { reason: "other" } }),
    ).toBeNull();
    expect(couponErrorReason(null)).toBeNull();
  });
});
