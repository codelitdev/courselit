import { describe, expect, it } from "bun:test";
import { type CheckoutLoadState, checkoutRenderState } from "./checkout-render-state";

const settled: CheckoutLoadState = {
  sessionSettled: true,
  hasSession: true,
  signedIn: false,
  loginMethodsLoaded: true,
  plansLoaded: true,
  planCount: 2,
};

describe("checkoutRenderState", () => {
  it("waits only for the checkout session before rendering the page", () => {
    expect(checkoutRenderState({ ...settled, sessionSettled: false, hasSession: false }).page).toBe(
      "loading",
    );
    expect(
      checkoutRenderState({
        sessionSettled: true,
        hasSession: true,
        signedIn: undefined,
        loginMethodsLoaded: false,
        plansLoaded: false,
        planCount: 0,
      }),
    ).toEqual({ page: "ready", personalInfo: "skeleton", plans: "skeleton" });
  });

  it("reports a missing or expired session as unavailable", () => {
    expect(checkoutRenderState({ ...settled, hasSession: false }).page).toBe("unavailable");
  });

  it("shows the learner as soon as they are known to be signed in", () => {
    expect(
      checkoutRenderState({ ...settled, signedIn: true, loginMethodsLoaded: false })
        .personalInfo,
    ).toBe("learner");
  });

  it("holds the sign-in form until the school's sign-in methods arrive", () => {
    expect(
      checkoutRenderState({ ...settled, signedIn: false, loginMethodsLoaded: false })
        .personalInfo,
    ).toBe("skeleton");
    expect(checkoutRenderState({ ...settled, signedIn: false }).personalInfo).toBe("login");
    expect(checkoutRenderState({ ...settled, signedIn: undefined }).personalInfo).toBe(
      "skeleton",
    );
  });

  it("lists plans, or says there are none only once they have loaded", () => {
    expect(checkoutRenderState(settled).plans).toBe("list");
    expect(checkoutRenderState({ ...settled, planCount: 0, plansLoaded: false }).plans).toBe(
      "skeleton",
    );
    expect(checkoutRenderState({ ...settled, planCount: 0 }).plans).toBe("empty");
  });
});
