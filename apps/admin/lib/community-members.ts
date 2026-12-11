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
  /** Matching members the action left alone (unpaid requests, the owner). */
  skipped = 0,
): string {
  const done = { approve: "approved", reject: "rejected", remove: "removed" }[action];
  const parts = [`${result.succeeded.toLocaleString("en-US")} ${done}.`];
  if (result.failed > 0) {
    parts.push(
      result.failed === 1
        ? "1 couldn't be changed."
        : `${result.failed.toLocaleString("en-US")} couldn't be changed.`,
    );
  }
  if (skipped > 0) {
    const count = skipped.toLocaleString("en-US");
    parts.push(
      action === "approve"
        ? `${count} skipped: still waiting on payment.`
        : `${count} skipped.`,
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

/** The most members one bulk request may name (the API's limit). */
export const BULK_MEMBERS_CHUNK_SIZE = 100;

/** `items` split into runs of at most `size`. */
export function chunk<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += step) {
    chunks.push(items.slice(index, index + step));
  }
  return chunks;
}

export type BulkResponse = {
  results: Array<{ ok: boolean; error?: { message?: string } }>;
  succeeded: number;
  failed: number;
  nextCursor?: string | null;
};

export type BulkTotals = {
  succeeded: number;
  failed: number;
  /** The first per-member error message, to explain the failures. */
  firstError: string | null;
  /** Set when a request failed outright; members after it weren't tried. */
  requestError: unknown;
};

function addResponse(totals: BulkTotals, response: BulkResponse): BulkTotals {
  return {
    ...totals,
    succeeded: totals.succeeded + response.succeeded,
    failed: totals.failed + response.failed,
    firstError:
      totals.firstError ??
      response.results.find((item) => !item.ok)?.error?.message ??
      null,
  };
}

const NO_TOTALS: BulkTotals = { succeeded: 0, failed: 0, firstError: null, requestError: null };

/**
 * Sends a bulk action for `ids` in requests of at most `size` members, one at
 * a time, reporting progress after each. A request that fails outright stops
 * the run; the totals say how far it got.
 */
export async function runBulkInChunks(
  ids: ReadonlyArray<string>,
  send: (chunk: string[]) => Promise<BulkResponse>,
  onProgress: (done: number, total: number) => void = () => {},
  size = BULK_MEMBERS_CHUNK_SIZE,
): Promise<BulkTotals> {
  let totals = NO_TOTALS;
  let done = 0;
  onProgress(0, ids.length);
  for (const part of chunk(ids, size)) {
    try {
      totals = addResponse(totals, await send(part));
    } catch (caught) {
      return { ...totals, requestError: caught };
    }
    done += part.length;
    onProgress(done, ids.length);
  }
  return totals;
}

/**
 * Applies a bulk action to every member matching the list's filters: the API
 * handles one page per request and returns a cursor for the next, until none
 * is left. `maxPages` stops a runaway loop.
 */
export async function runBulkOnMatching(
  send: (cursor: string | null) => Promise<BulkResponse>,
  onProgress: (done: number) => void = () => {},
  maxPages = 10_000,
): Promise<BulkTotals> {
  let totals = NO_TOTALS;
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    let response: BulkResponse;
    try {
      response = await send(cursor);
    } catch (caught) {
      return { ...totals, requestError: caught };
    }
    totals = addResponse(totals, response);
    onProgress(totals.succeeded + totals.failed);
    cursor = response.nextCursor ?? null;
    if (!cursor) break;
  }
  return totals;
}

export type MemberStatusCounts = Partial<Record<string, number>>;
/**
 * The member list's tabs. "trialing" (active members on a free trial) has no
 * status count, so it never offers "select all matching".
 */
export type MemberListFilter = "all" | "pending" | "active" | "trialing" | "rejected" | "banned";

/**
 * How many members matching the list's filter can be selected: waiting
 * requests and active members (rejected and banned ones have no checkbox).
 */
export function matchingMemberCount(
  counts: MemberStatusCounts | null | undefined,
  filter: MemberListFilter,
): number | null {
  if (!counts) return null;
  const targets = matchingBulkTargets(counts, filter);
  return targets.approve + targets.remove;
}

/**
 * How many members each bulk action reaches when everyone matching the filter
 * is selected: approve and reject take the waiting requests, remove the active
 * members. Approve skips unpaid requests and remove skips the owner, so these
 * are upper bounds.
 */
export function matchingBulkTargets(
  counts: MemberStatusCounts | null | undefined,
  filter: MemberListFilter,
): Record<BulkMemberAction, number> {
  const pending = filter === "all" || filter === "pending" ? (counts?.pending ?? 0) : 0;
  const active = filter === "all" || filter === "active" ? (counts?.active ?? 0) : 0;
  return { approve: pending, reject: pending, remove: active };
}

/**
 * Whether to offer "select all N matching": every selectable member on the
 * loaded pages is selected and the filter matches more than are loaded.
 */
export function canOfferSelectAllMatching(input: {
  allLoadedSelected: boolean;
  loadedCount: number;
  matchingCount: number | null;
}): boolean {
  return (
    input.allLoadedSelected &&
    input.matchingCount !== null &&
    input.matchingCount > input.loadedCount
  );
}

/** "Approving… 200 of 1,500" while a bulk action runs. */
export function bulkProgressLabel(
  action: BulkMemberAction,
  done: number,
  total: number | null,
): string {
  const verb = { approve: "Approving", reject: "Rejecting", remove: "Removing" }[action];
  return total !== null && total > 0
    ? `${verb}… ${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
    : `${verb}… ${done.toLocaleString("en-US")} done`;
}
