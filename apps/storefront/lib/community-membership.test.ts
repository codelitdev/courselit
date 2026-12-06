import { describe, expect, it } from "bun:test";
import {
  asksJoiningReason,
  checkoutAwaitsApproval,
  pendingCommunityName,
} from "./community-membership";

describe("pendingCommunityName", () => {
  it("names the community while the join request waits for approval", () => {
    expect(
      pendingCommunityName({
        id: "c",
        name: "Makers",
        membership: { status: "pending" },
      }),
    ).toBe("Makers");
  });

  it("is null for members, rejected requests and non-members", () => {
    expect(
      pendingCommunityName({
        id: "c",
        name: "Makers",
        membership: { status: "active" },
      }),
    ).toBeNull();
    expect(
      pendingCommunityName({
        id: "c",
        name: "Makers",
        membership: { status: "rejected" },
      }),
    ).toBeNull();
    expect(
      pendingCommunityName({ id: "c", name: "Makers", membership: null }),
    ).toBeNull();
    expect(pendingCommunityName(null)).toBeNull();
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
