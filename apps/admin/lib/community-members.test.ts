import { describe, expect, it } from "bun:test";
import {
  canApproveRequest,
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
