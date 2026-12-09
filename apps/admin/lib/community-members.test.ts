import { describe, expect, it } from "bun:test";
import {
  bulkActionTargets,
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
