/**
 * What each part of the checkout page shows while its requests settle. The
 * page renders as soon as the checkout session arrives; the sign-in status,
 * the school's sign-in methods and the plans each fill in their own section
 * when they load, so a slow request never blanks the whole form.
 */
export type CheckoutLoadState = {
  /** The checkout session request has settled. */
  sessionSettled: boolean;
  hasSession: boolean;
  /** `undefined` while `/learner/me` is still loading. */
  signedIn: boolean | undefined;
  loginMethodsLoaded: boolean;
  plansLoaded: boolean;
  planCount: number;
};

export type CheckoutRenderState = {
  page: "loading" | "unavailable" | "ready";
  personalInfo: "skeleton" | "learner" | "login";
  plans: "skeleton" | "list" | "empty";
};

export function checkoutRenderState(state: CheckoutLoadState): CheckoutRenderState {
  const page = !state.sessionSettled
    ? "loading"
    : state.hasSession
      ? "ready"
      : "unavailable";
  const personalInfo =
    state.signedIn === true
      ? "learner"
      : state.signedIn === false && state.loginMethodsLoaded
        ? "login"
        : "skeleton";
  // An empty list means "still loading" until the plans arrive; telling
  // visitors the offer isn't available yet sent them away.
  const plans = state.planCount > 0 ? "list" : state.plansLoaded ? "empty" : "skeleton";
  return { page, personalInfo, plans };
}
