import { describe, expect, it } from "bun:test";
import {
  bulkActionTargets,
  bulkProgressLabel,
  canOfferSelectAllMatching,
  chunk,
  matchingBulkTargets,
  matchingMemberCount,
  runBulkInChunks,
  runBulkOnMatching,
  bulkRejectDialogCopy,
  bulkResultNotice,
  canApproveRequest,
  canSelectMember,
  formatTotalPaid,
  paymentMethodLabel,
  rejectDialogCopy,
  shortSubscriptionId,
} from "./community-members";

describe("community member subscription labels", () => {
  it("names the payment provider", () => {
    expect(paymentMethodLabel("stripe")).toBe("Stripe");
    expect(paymentMethodLabel("razorpay")).toBe("Razorpay");
    expect(paymentMethodLabel("paypal")).toBe("paypal");
    expect(paymentMethodLabel(null)).toBeNull();
  });

  it("shortens long subscription ids", () => {
    expect(shortSubscriptionId("sub_1Q2w3E4r5T6y7U")).toBe("sub_1Q2w3E4r…");
    expect(shortSubscriptionId("sub_short")).toBe("sub_short");
  });
});

describe("rejectDialogCopy", () => {
  it("warns that rejecting a paid request refunds the payment", () => {
    const copy = rejectDialogCopy({ removing: false, paymentReceived: true });
    expect(copy.title).toBe("Reject and refund this request?");
    expect(copy.description).toContain("refunds their payment");
    expect(copy.confirm).toBe("Reject and refund");
  });

  it("keeps the plain copy for unpaid requests and removals", () => {
    expect(rejectDialogCopy({ removing: false }).confirm).toBe("Reject request");
    expect(rejectDialogCopy({ removing: false }).description).not.toContain("refund");
    expect(rejectDialogCopy({ removing: true, paymentReceived: true }).confirm).toBe(
      "Remove member",
    );
  });
});

describe("canApproveRequest", () => {
  it("holds back requests whose payment never arrived", () => {
    expect(canApproveRequest({ awaitingPayment: true })).toBe(false);
  });

  it("approves paid and free requests", () => {
    expect(canApproveRequest({ awaitingPayment: false })).toBe(true);
    expect(canApproveRequest({})).toBe(true);
  });
});

describe("bulk member actions", () => {
  const members = [
    { id: "a", status: "pending", role: "member" },
    { id: "b", status: "pending", role: "member", awaitingPayment: true },
    { id: "c", status: "active", role: "moderator" },
    { id: "d", status: "active", role: "owner" },
    { id: "e", status: "rejected", role: "member" },
  ];

  it("never selects the owner or members who are neither waiting nor active", () => {
    expect(members.filter(canSelectMember).map((member) => member.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("sends each action only the selected members it applies to", () => {
    expect(bulkActionTargets(members, new Set(["a", "b", "c", "d", "e"]))).toEqual({
      approve: ["a"],
      reject: ["a", "b"],
      remove: ["c"],
    });
    expect(bulkActionTargets(members, new Set(["c"]))).toEqual({
      approve: [],
      reject: [],
      remove: ["c"],
    });
  });

  it("counts people in the confirmation and the result", () => {
    expect(bulkRejectDialogCopy("remove", 1).title).toBe("Remove 1 person?");
    expect(bulkRejectDialogCopy("reject", 3).title).toBe("Reject 3 people?");
    expect(bulkRejectDialogCopy("reject", 3).description).toContain("refunded");
    expect(bulkResultNotice("approve", { succeeded: 3, failed: 0 })).toBe("3 approved.");
    expect(bulkResultNotice("remove", { succeeded: 2, failed: 1 })).toBe(
      "2 removed. 1 couldn't be changed.",
    );
  });
});

describe("formatTotalPaid", () => {
  const format = (amountMinor: number, currency: string) => `${currency}${amountMinor}`;

  it("joins each currency and shows a dash for nothing paid", () => {
    expect(formatTotalPaid(undefined, format)).toBe("—");
    expect(formatTotalPaid([], format)).toBe("—");
    expect(
      formatTotalPaid(
        [
          { currency: "EUR", amountMinor: 500 },
          { currency: "USD", amountMinor: 1000 },
        ],
        format,
      ),
    ).toBe("EUR500 + USD1000");
  });
});

describe("bulk member actions over many members", () => {
  const ok = (n: number, failed = 0, nextCursor?: string | null) => ({
    results: [
      ...Array.from({ length: n }, () => ({ ok: true })),
      ...Array.from({ length: failed }, () => ({
        ok: false,
        error: { message: "Not waiting." },
      })),
    ],
    succeeded: n,
    failed,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  });

  it("splits ids into requests of at most 100", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
    const ids = Array.from({ length: 250 }, (_, index) => `m${index}`);
    expect(chunk(ids, 100).map((part) => part.length)).toEqual([100, 100, 50]);
  });

  it("sends chunks one by one, adds up the results and reports progress", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => `m${index}`);
    const sent: number[] = [];
    const progress: Array<[number, number]> = [];
    const totals = await runBulkInChunks(
      ids,
      async (part) => {
        sent.push(part.length);
        return sent.length === 2 ? ok(part.length - 1, 1) : ok(part.length);
      },
      (done, total) => progress.push([done, total]),
    );
    expect(sent).toEqual([100, 100, 50]);
    expect(totals).toMatchObject({ succeeded: 249, failed: 1, firstError: "Not waiting." });
    expect(totals.requestError).toBeNull();
    expect(progress).toEqual([
      [0, 250],
      [100, 250],
      [200, 250],
      [250, 250],
    ]);
  });

  it("stops at a request that fails outright and keeps what was done", async () => {
    let calls = 0;
    const totals = await runBulkInChunks(
      Array.from({ length: 300 }, (_, index) => `m${index}`),
      async (part) => {
        calls += 1;
        if (calls === 2) throw new Error("offline");
        return ok(part.length);
      },
    );
    expect(calls).toBe(2);
    expect(totals.succeeded).toBe(100);
    expect((totals.requestError as Error).message).toBe("offline");
  });

  it("follows the API's cursor until every matching member is done", async () => {
    const cursors: Array<string | null> = [];
    const pages = [ok(100, 0, "c1"), ok(98, 2, "c2"), ok(30, 0, null)];
    const progress: number[] = [];
    const totals = await runBulkOnMatching(
      async (cursor) => {
        cursors.push(cursor);
        return pages[cursors.length - 1]!;
      },
      (done) => progress.push(done),
    );
    expect(cursors).toEqual([null, "c1", "c2"]);
    expect(totals).toMatchObject({ succeeded: 228, failed: 2 });
    expect(progress).toEqual([100, 200, 230]);
    // A runaway cursor stops at the page cap.
    let calls = 0;
    await runBulkOnMatching(
      async () => {
        calls += 1;
        return ok(1, 0, "again");
      },
      () => {},
      5,
    );
    expect(calls).toBe(5);
  });

  it("counts the members a filter matches and each action can reach", () => {
    const counts = { active: 1450, pending: 50, rejected: 3, banned: 2 };
    // Only waiting and active members can be selected.
    expect(matchingMemberCount(counts, "all")).toBe(1500);
    expect(matchingMemberCount(counts, "pending")).toBe(50);
    expect(matchingMemberCount(counts, "rejected")).toBe(0);
    expect(matchingMemberCount(null, "all")).toBeNull();
    expect(matchingBulkTargets(counts, "all")).toEqual({
      approve: 50,
      reject: 50,
      remove: 1450,
    });
    expect(matchingBulkTargets(counts, "pending")).toEqual({
      approve: 50,
      reject: 50,
      remove: 0,
    });
    expect(matchingBulkTargets(counts, "banned")).toEqual({
      approve: 0,
      reject: 0,
      remove: 0,
    });    // Status counts can't say who is on a trial, so the "On trial" tab never
    // offers to act on every match (that would reach all active members).
    expect(matchingMemberCount(counts, "trialing")).toBe(0);
    expect(
      canOfferSelectAllMatching({
        allLoadedSelected: true,
        loadedCount: 50,
        matchingCount: matchingMemberCount(counts, "trialing"),
      }),
    ).toBe(false);
  });

  it("offers select-all-matching only when more match than are loaded", () => {
    expect(
      canOfferSelectAllMatching({ allLoadedSelected: true, loadedCount: 50, matchingCount: 1505 }),
    ).toBe(true);
    expect(
      canOfferSelectAllMatching({ allLoadedSelected: true, loadedCount: 50, matchingCount: 50 }),
    ).toBe(false);
    expect(
      canOfferSelectAllMatching({ allLoadedSelected: false, loadedCount: 50, matchingCount: 1505 }),
    ).toBe(false);
    expect(
      canOfferSelectAllMatching({ allLoadedSelected: true, loadedCount: 50, matchingCount: null }),
    ).toBe(false);
  });

  it("says how many matching members were skipped", () => {
    expect(bulkResultNotice("approve", { succeeded: 28, failed: 0 }, 22)).toBe(
      "28 approved. 22 skipped: still waiting on payment.",
    );
    expect(bulkResultNotice("remove", { succeeded: 1450, failed: 2 }, 1)).toBe(
      "1,450 removed. 2 couldn't be changed. 1 skipped.",
    );
  });

  it("labels progress", () => {
    expect(bulkProgressLabel("approve", 200, 1500)).toBe("Approving… 200 of 1,500");
    expect(bulkProgressLabel("remove", 100, null)).toBe("Removing… 100 done");
  });
});
