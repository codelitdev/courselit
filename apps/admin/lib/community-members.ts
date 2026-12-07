/** The payment provider, as people know it. */
export function paymentMethodLabel(method: string | null): string | null {
  if (!method) return null;
  const labels: Record<string, string> = {
    stripe: "Stripe",
    razorpay: "Razorpay",
  };
  return labels[method.toLowerCase()] ?? method;
}

/** "sub_1Q2w3E4r5T…" for a long id; short ids are shown whole. */
export function shortSubscriptionId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 12)}…` : id;
}

/**
 * Whether staff can approve a join request now. A request on a paid plan
 * whose payment never arrived (an abandoned checkout) can't be: approving it
 * would let the learner in for free. Once they pay it becomes an ordinary
 * paid request.
 */
export function canApproveRequest(member: { awaitingPayment?: boolean }): boolean {
  return !member.awaitingPayment;
}

/**
 * The confirmation shown before staff turn someone away. Rejecting a join
 * request that has already paid refunds the payment, so the dialog says so.
 */
export function rejectDialogCopy(input: {
  removing: boolean;
  paymentReceived?: boolean;
}): { title: string; description: string; confirm: string } {
  if (input.removing) {
    return {
      title: "Remove this member?",
      description: "They lose access to the community right away. Tell them why.",
      confirm: "Remove member",
    };
  }
  if (input.paymentReceived) {
    return {
      title: "Reject and refund this request?",
      description:
        "They already paid to join. Rejecting refunds their payment in full and stops any further charges. Tell them why, so they know what to do next.",
      confirm: "Reject and refund",
    };
  }
  return {
    title: "Reject this request?",
    description: "Tell them why, so they know what to do next.",
    confirm: "Reject request",
  };
}
