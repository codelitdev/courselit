import { describe, expect, it } from "bun:test";
import {
  couponErrorReason,
  couponFromParam,
  couponToApply,
  couponWaitsForSignIn,
  forgetsLinkCoupon,
  readCouponCookie,
} from "./checkout-coupon";
import { type CheckoutTrialSession, checkoutTrialState } from "./checkout-trial";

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

  describe("which code a checkout session gets", () => {
    const open = { id: "cs_2", status: "open", checkoutId: null, coupon: null };
    const none = new Set<string>();

    it("carries the learner's code to a newly chosen plan before a link's", () => {
      expect(
        couponToApply({
          session: open,
          wantedCode: "SPRING",
          linkCode: "LINK",
          tried: none,
        }),
      ).toEqual({ code: "SPRING", fromLink: false });
      expect(
        couponToApply({
          session: open,
          wantedCode: null,
          linkCode: "LINK",
          tried: none,
        }),
      ).toEqual({ code: "LINK", fromLink: true });
      expect(
        couponToApply({ session: open, wantedCode: null, linkCode: null, tried: none }),
      ).toBeNull();
    });

    it("tries each session once and leaves alone one with a code or being paid", () => {
      const input = { wantedCode: "SPRING", linkCode: "LINK" };
      expect(
        couponToApply({ ...input, session: open, tried: new Set(["cs_2"]) }),
      ).toBeNull();
      expect(
        couponToApply({
          ...input,
          session: { ...open, coupon: { code: "OTHER" } },
          tried: none,
        }),
      ).toBeNull();
      expect(
        couponToApply({
          ...input,
          session: { ...open, checkoutId: "chk_1" },
          tried: none,
        }),
      ).toBeNull();
      expect(
        couponToApply({
          ...input,
          session: { ...open, status: "completed" },
          tried: none,
        }),
      ).toBeNull();
    });

    it("forgets a refused link code unless the learner was only rate limited", () => {
      expect(forgetsLinkCoupon("coupon_not_applicable")).toBe(true);
      expect(forgetsLinkCoupon(null)).toBe(true);
      expect(forgetsLinkCoupon("rate_limited")).toBe(false);
    });

    it("keeps a link code refused only because a free trial is on offer", () => {
      expect(forgetsLinkCoupon("coupon_trial_unsupported")).toBe(false);
    });

    it("reads the free-trial refusal from the API's error body", () => {
      expect(
        couponErrorReason({ details: { reason: "coupon_trial_unsupported" } }),
      ).toBe("coupon_trial_unsupported");
    });
  });

  describe("couponWaitsForSignIn", () => {
    const trialPlan: CheckoutTrialSession = {
      planType: "subscription",
      trialDays: 7,
      trialAvailable: false,
      firstChargeAt: null,
      trialRequiresPaymentMethod: true,
    };

    it("holds a code back while it isn't known whose trial it is", () => {
      // Before sign-in, and while the sign-in check is still running.
      expect(
        couponWaitsForSignIn(checkoutTrialState(trialPlan, { signedIn: false })),
      ).toBe(true);
      expect(
        couponWaitsForSignIn(checkoutTrialState(trialPlan, { signedIn: undefined })),
      ).toBe(true);
    });

    it("tries the code once the learner is known, or when there's no trial", () => {
      // Trial used: the code applies as usual.
      expect(
        couponWaitsForSignIn(checkoutTrialState(trialPlan, { signedIn: true })),
      ).toBe(false);
      // Trial left: the API refuses the code and the page says why.
      expect(
        couponWaitsForSignIn(
          checkoutTrialState(
            { ...trialPlan, trialAvailable: true },
            { signedIn: true },
          ),
        ),
      ).toBe(false);
      expect(
        couponWaitsForSignIn(
          checkoutTrialState({ ...trialPlan, trialDays: null }, { signedIn: false }),
        ),
      ).toBe(false);
    });
  });
});
