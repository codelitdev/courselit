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

/** The `checkout.*` message on the checkout button, null while it isn't known yet. */
export type CheckoutSubmitLabel =
  | "pleaseWait"
  | "requestToJoin"
  | "joinForFree"
  | "getForFree"
  | "startFreeTrial"
  | "completePurchase";

/**
 * The checkout button's words. Free and paid read differently, so the button
 * waits (null: show a placeholder) until the plan is known rather than flash
 * "Complete Purchase" on a free item. A community's button also waits for the
 * community itself, which says whether joining needs approval.
 */
export function checkoutSubmitLabel(state: {
  busy: boolean;
  resourceType: "product" | "community";
  /** The plan and its resource have loaded. */
  plansLoaded: boolean;
  /** Whether the chosen plan is free; null while no plan is known. */
  freePlan: boolean | null;
  needsJoiningReason: boolean;
  /** The learner starts a free trial instead of paying now. */
  startsTrial?: boolean;
}): CheckoutSubmitLabel | null {
  if (state.busy) return "pleaseWait";
  if (state.freePlan === null) return null;
  if (state.resourceType === "community" && !state.plansLoaded) return null;
  if (state.needsJoiningReason && state.freePlan) return "requestToJoin";
  if (state.freePlan) return state.resourceType === "community" ? "joinForFree" : "getForFree";
  return state.startsTrial ? "startFreeTrial" : "completePurchase";
}
