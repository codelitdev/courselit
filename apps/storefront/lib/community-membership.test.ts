import { describe, expect, it } from "bun:test";
import {
  asksJoiningReason,
  checkoutAwaitsApproval,
  pendingCommunityRequest,
} from "./community-membership";

describe("pendingCommunityRequest", () => {
  it("is the learner's waiting request, and whether it has paid", () => {
    expect(
      pendingCommunityRequest({ id: "c", name: "Makers", membership: { status: "pending" } }),
    ).toEqual({ id: "c", name: "Makers", paid: false });
    expect(
      pendingCommunityRequest({
        id: "c",
        name: "Makers",
        membership: { status: "pending", paymentReceived: true },
      }),
    ).toEqual({ id: "c", name: "Makers", paid: true });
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
