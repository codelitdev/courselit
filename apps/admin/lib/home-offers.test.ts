import { describe, expect, it } from "bun:test";
import { homeOffers } from "./home-offers";

const product = {
  id: "prd_1",
  slug: "desk-yoga",
  kind: "course" as const,
  title: " Desk Yoga ",
  description: "Reset",
  featuredImage: null,
  priceMinor: 2900,
  currency: "USD",
};
const community = {
  id: "com_1",
  slug: "community",
  name: "Club",
  description: "",
  featuredImage: null,
  membersCount: 2,
  enabled: true,
  deletedAt: null,
};

describe("homepage offers in the page editor", () => {
  it("lists products first, then the community at its default plan's price", () => {
    const offers = homeOffers([product], community, [
      { amountMinor: 900, currency: "EUR", isDefault: false },
      { amountMinor: 0, currency: "EUR", isDefault: true },
    ]);
    expect(offers.map((offer) => [offer.kind, offer.title, offer.priceMinor])).toEqual([
      ["course", "Desk Yoga", 2900],
      ["community", "Club", 0],
    ]);
  });

  it("marks what can't be bought", () => {
    const offers = homeOffers([{ ...product, onSale: false }], community, []);
    expect(offers.map((offer) => offer.onSale)).toEqual([false, false]);
  });

  it("leaves out a community that isn't live and offers without a title", () => {
    expect(homeOffers([], { ...community, enabled: false }, [])).toEqual([]);
    expect(homeOffers([], { ...community, deletedAt: "2026-12-01" }, [])).toEqual([]);
    expect(homeOffers([{ ...product, title: " " }], null, [])).toEqual([]);
  });
});
