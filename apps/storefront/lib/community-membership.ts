export type CommunityWithViewerMembership = {
  id: string;
  name: string;
  membership?: {
    status?: string;
    paymentReceived?: boolean;
    awaitingPayment?: boolean;
    paymentPlanId?: string | null;
  } | null;
};

/**
 * Whether checkout asks the learner why they want to join. A community that
 * approves its members asks on every plan, free or paid, so staff can read
 * the answer before letting them in.
 */
export function asksJoiningReason(input: {
  resourceType: "product" | "community";
  autoAcceptMembers?: boolean;
}): boolean {
  return input.resourceType === "community" && input.autoAcceptMembers === false;
}

/**
 * A paid community checkout whose join request is still waiting for staff:
 * the payment went through, but the learner isn't in yet.
 *
 * `membershipStatus` can be stale: a payment taken in the page (Razorpay)
 * doesn't reload it, so it still says what it said before checkout started,
 * when there was no request yet. Without a known status, a community that
 * approves its members is waiting for approval (#1207).
 */
export function checkoutAwaitsApproval(input: {
  resourceType: "product" | "community";
  checkoutStatus: string | null;
  amountMinor: number;
  membershipStatus: string | null;
  autoAcceptMembers?: boolean;
}): boolean {
  return (
    input.resourceType === "community" &&
    input.checkoutStatus === "paid" &&
    input.amountMinor > 0 &&
    (input.membershipStatus === "pending" ||
      (input.membershipStatus === null && input.autoAcceptMembers === false))
  );
}

/**
 * The learner's own join request still waiting for approval, with whether it
 * has paid (withdrawing a paid request refunds it); otherwise null.
 * `unpaidPlanId` is set for a request on a paid plan whose payment never went
 * through: it can't be approved until it's paid, so the learner is offered
 * checkout for that plan again (#1206). `paidPlanIds` are the community's
 * plans that cost money.
 */
export function pendingCommunityRequest(
  community: CommunityWithViewerMembership | null | undefined,
  paidPlanIds: ReadonlySet<string> = new Set(),
): { id: string; name: string; paid: boolean; unpaidPlanId: string | null } | null {
  if (community?.membership?.status !== "pending") return null;
  const paid = community.membership.paymentReceived === true;
  const planId = community.membership.paymentPlanId ?? null;
  return {
    id: community.id,
    name: community.name,
    paid,
    unpaidPlanId:
      requestMayAwaitPayment(community) && planId && paidPlanIds.has(planId)
        ? planId
        : null,
  };
}

/** Whether the learner's join request is on a plan and still unpaid. */
export function requestMayAwaitPayment(
  community: CommunityWithViewerMembership | null | undefined,
): boolean {
  return (
    community?.membership?.status === "pending" &&
    community.membership.awaitingPayment === true &&
    Boolean(community.membership.paymentPlanId)
  );
}
