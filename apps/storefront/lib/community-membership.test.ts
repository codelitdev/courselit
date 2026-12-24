import { describe, expect, it } from "bun:test";
import {
  asksJoiningReason,
  checkoutAwaitsApproval,
  pendingCommunityRequest,
  requestMayAwaitPayment,
} from "./community-membership";

describe("pendingCommunityRequest", () => {
  it("is the learner's waiting request, and whether it has paid", () => {
    expect(
      pendingCommunityRequest({ id: "c", name: "Makers", membership: { status: "pending" } }),
    ).toEqual({ id: "c", name: "Makers", paid: false, unpaidPlanId: null });
    expect(
      pendingCommunityRequest({
        id: "c",
        name: "Makers",
        membership: { status: "pending", paymentReceived: true },
      }),
    ).toEqual({ id: "c", name: "Makers", paid: true, unpaidPlanId: null });
  });

  it("offers payment again for an unpaid request on a paid plan (#1206)", () => {
    const unpaid = {
      id: "c",
      name: "Makers",
      membership: {
        status: "pending",
        paymentReceived: false,
        awaitingPayment: true,
        paymentPlanId: "pln_paid",
      },
    };
    expect(requestMayAwaitPayment(unpaid)).toBe(true);
    expect(pendingCommunityRequest(unpaid, new Set(["pln_paid"]))?.unpaidPlanId).toBe(
      "pln_paid",
    );
    // A free plan's request waits for approval as before.
    expect(pendingCommunityRequest(unpaid, new Set(["pln_other"]))?.unpaidPlanId).toBeNull();
    // A paid request waits for approval.
    expect(
      pendingCommunityRequest(
        { ...unpaid, membership: { ...unpaid.membership, paymentReceived: true, awaitingPayment: false } },
        new Set(["pln_paid"]),
      )?.unpaidPlanId,
    ).toBeNull();
    // So does one whose discount code took the whole payment off.
    const discounted = {
      ...unpaid,
      membership: { ...unpaid.membership, awaitingPayment: false },
    };
    expect(requestMayAwaitPayment(discounted)).toBe(false);
    expect(pendingCommunityRequest(discounted, new Set(["pln_paid"]))).toMatchObject({
      paid: false,
      unpaidPlanId: null,
    });
    expect(
      requestMayAwaitPayment({ ...unpaid, membership: { status: "pending" } }),
    ).toBe(false);
  });

  it("is null for members, rejected requests and non-members", () => {
    expect(
      pendingCommunityRequest({ id: "c", name: "Makers", membership: { status: "active" } }),
    ).toBeNull();
    expect(
      pendingCommunityRequest({ id: "c", name: "Makers", membership: { status: "rejected" } }),
    ).toBeNull();
    expect(pendingCommunityRequest({ id: "c", name: "Makers", membership: null })).toBeNull();
    expect(pendingCommunityRequest(null)).toBeNull();
  });
});

describe("asksJoiningReason", () => {
  it("asks on every plan of a community that approves its members", () => {
    expect(asksJoiningReason({ resourceType: "community", autoAcceptMembers: false })).toBe(
      true,
    );
  });

  it("doesn't ask when the community lets everyone in, or for products", () => {
    expect(asksJoiningReason({ resourceType: "community", autoAcceptMembers: true })).toBe(
      false,
    );
    expect(asksJoiningReason({ resourceType: "community" })).toBe(false);
    expect(asksJoiningReason({ resourceType: "product", autoAcceptMembers: false })).toBe(
      false,
    );
  });
});

describe("checkoutAwaitsApproval", () => {
  it("is true for a paid community join still waiting for approval", () => {
    expect(
      checkoutAwaitsApproval({
        resourceType: "community",
        checkoutStatus: "paid",
        amountMinor: 1000,
        membershipStatus: "pending",
      }),
    ).toBe(true);
  });

  it("is true when the page never saw the request, in a community that approves members (#1207)", () => {
    const paid = {
      resourceType: "community" as const,
      checkoutStatus: "paid",
      amountMinor: 1000,
      membershipStatus: null,
    };
    expect(checkoutAwaitsApproval({ ...paid, autoAcceptMembers: false })).toBe(true);
    expect(checkoutAwaitsApproval({ ...paid, autoAcceptMembers: true })).toBe(false);
    expect(checkoutAwaitsApproval(paid)).toBe(false);
    expect(
      checkoutAwaitsApproval({
        ...paid,
        membershipStatus: "active",
        autoAcceptMembers: false,
      }),
    ).toBe(false);
  });

  it("is false once approved, before payment, for free requests, or for products", () => {
    expect(
      checkoutAwaitsApproval({
        resourceType: "community",
        checkoutStatus: "paid",
        amountMinor: 0,
        membershipStatus: "pending",
      }),
    ).toBe(false);
    expect(
      checkoutAwaitsApproval({
        resourceType: "community",
        checkoutStatus: "paid",
        amountMinor: 1000,
        membershipStatus: "active",
      }),
    ).toBe(false);
    expect(
      checkoutAwaitsApproval({
        resourceType: "community",
        checkoutStatus: "pending",
        amountMinor: 1000,
        membershipStatus: "pending",
      }),
    ).toBe(false);
    expect(
      checkoutAwaitsApproval({
        resourceType: "product",
        checkoutStatus: "paid",
        amountMinor: 1000,
        membershipStatus: "pending",
      }),
    ).toBe(false);
  });
});
