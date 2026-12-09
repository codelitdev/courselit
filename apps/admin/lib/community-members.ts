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

export type BulkMemberAction = "approve" | "reject" | "remove";

type BulkMember = {
  id: string;
  status: string;
  role: string;
  awaitingPayment?: boolean;
};

/** Members a bulk action can pick: waiting requests and active members, never the owner. */
export function canSelectMember(member: BulkMember): boolean {
  return (
    member.role !== "owner" && (member.status === "pending" || member.status === "active")
  );
}

/**
 * The selected members each bulk action applies to: approve and reject take
 * waiting requests (approve only those whose payment arrived), remove takes
 * active members.
 */
export function bulkActionTargets(
  members: ReadonlyArray<BulkMember>,
  selectedIds: ReadonlySet<string>,
): Record<BulkMemberAction, string[]> {
  const selected = members.filter(
    (member) => selectedIds.has(member.id) && canSelectMember(member),
  );
  const pending = selected.filter((member) => member.status === "pending");
  return {
    approve: pending.filter(canApproveRequest).map((member) => member.id),
    reject: pending.map((member) => member.id),
    remove: selected
      .filter((member) => member.status === "active")
      .map((member) => member.id),
  };
}

/** The confirmation shown before rejecting or removing several people. */
export function bulkRejectDialogCopy(
  action: "reject" | "remove",
  count: number,
): { title: string; description: string; confirm: string } {
  const people = count === 1 ? "1 person" : `${count} people`;
  if (action === "remove") {
    return {
      title: `Remove ${people}?`,
      description:
        "They lose access to the community right away, and any community billing stops. Tell them why.",
      confirm: "Remove members",
    };
  }
  return {
    title: `Reject ${people}?`,
    description:
      "Requests that were already paid for are refunded in full. Tell them why, so they know what to do next.",
    confirm: "Reject requests",
  };
}

/** "3 approved." or "2 removed. 1 couldn't be changed." after a bulk action. */
export function bulkResultNotice(
  action: BulkMemberAction,
  result: { succeeded: number; failed: number },
): string {
  const done = { approve: "approved", reject: "rejected", remove: "removed" }[action];
  const parts = [`${result.succeeded} ${done}.`];
  if (result.failed > 0) {
    parts.push(
      result.failed === 1 ? "1 couldn't be changed." : `${result.failed} couldn't be changed.`,
    );
  }
  return parts.join(" ");
}

/** "$10.00 + €5.00", or "—" when nothing was paid. */
export function formatTotalPaid(
  totalPaid: ReadonlyArray<{ currency: string; amountMinor: number }> | undefined,
  format: (amountMinor: number, currency: string) => string,
): string {
  if (!totalPaid || totalPaid.length === 0) return "—";
  return totalPaid.map((entry) => format(entry.amountMinor, entry.currency)).join(" + ");
}

/** Hands a CSV file to the browser as a download. */
export function saveCsvFile(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
