export type CommunityWithViewerMembership = {
  id: string;
  name: string;
  membership?: { status?: string; paymentReceived?: boolean } | null;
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
 */
export function checkoutAwaitsApproval(input: {
  resourceType: "product" | "community";
  checkoutStatus: string | null;
  amountMinor: number;
  membershipStatus: string | null;
}): boolean {
  return (
    input.resourceType === "community" &&
    input.checkoutStatus === "paid" &&
    input.amountMinor > 0 &&
    input.membershipStatus === "pending"
  );
}

/**
 * The learner's own join request still waiting for approval, with whether it
 * has paid (withdrawing a paid request refunds it); otherwise null.
 */
export function pendingCommunityRequest(
  community: CommunityWithViewerMembership | null | undefined,
): { id: string; name: string; paid: boolean } | null {
  if (community?.membership?.status !== "pending") return null;
  return {
    id: community.id,
    name: community.name,
    paid: community.membership.paymentReceived === true,
  };
}
