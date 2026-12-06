export type CommunityWithViewerMembership = {
  id: string;
  name: string;
  membership?: { status?: string } | null;
};

/** The community's name when the learner has asked to join and is waiting
 * for the school to approve them; otherwise null. */
export function pendingCommunityName(
  community: CommunityWithViewerMembership | null | undefined,
): string | null {
  return community?.membership?.status === "pending" ? community.name : null;
}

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
