import { describe, expect, it } from "bun:test";
import { communityHomeOffer } from "./home-community-offer";

const community = {
  id: "com_1",
  slug: "community",
  name: "Desk Yoga Circle",
  description: "Daily practice together.",
  featuredImage: null,
  membersCount: 12,
  enabled: true,
  deletedAt: null,
};

describe("communityHomeOffer", () => {
  it("offers a live community at its default plan's price", () => {
    expect(
      communityHomeOffer(community, [
        { amountMinor: 1000, currency: "USD", isDefault: false },
        {
          amountMinor: 1200,
          currency: "USD",
          isDefault: true,
          type: "subscription",
          billingInterval: "month",
          installmentCount: null,
        },
      ]),
    ).toEqual({
      id: "com_1",
      slug: "community",
      kind: "community",
      title: "Desk Yoga Circle",
      description: "Daily practice together.",
      featuredImage: null,
      priceMinor: 1200,
      planType: "subscription",
      billingInterval: "month",
      installmentCount: null,
      currency: "USD",
      membersCount: 12,
    });
  });

  it("falls back to the first plan, and is not on sale without one", () => {
    expect(
      communityHomeOffer(community, [
        { amountMinor: 900, currency: "EUR", isDefault: false },
      ]),
    ).toMatchObject({ priceMinor: 900, currency: "EUR" });
    expect(communityHomeOffer(community, [])).toMatchObject({
      priceMinor: null,
      onSale: false,
    });
  });

  it("offers nothing for a missing, offline, deleted or unnamed community", () => {
    expect(communityHomeOffer(null, [])).toBeNull();
    expect(communityHomeOffer({ ...community, enabled: false }, [])).toBeNull();
    expect(
      communityHomeOffer({ ...community, deletedAt: "2026-12-01" }, []),
    ).toBeNull();
    expect(communityHomeOffer({ ...community, name: " " }, [])).toBeNull();
  });
});
