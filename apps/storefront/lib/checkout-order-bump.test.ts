import { describe, expect, it } from "bun:test";
import {
  type CheckoutOrderBump,
  orderBumpErrorReason,
  orderBumpHeadline,
  orderBumpOnSpecial,
  summaryItemLines,
  visibleOrderBump,
} from "./checkout-order-bump";

const bump: CheckoutOrderBump = {
  id: "offer_1",
  headline: null,
  description: "Templates for every lesson",
  product: { id: "p2", title: "Brush Kit", kind: "download", featuredImage: null },
  listAmountMinor: 3000,
  amountMinor: 2000,
  selected: false,
};

const main = {
  kind: "main" as const,
  title: "Watercolor Basics",
  planName: "Lifetime",
  amountMinor: 4900,
  discountAmountMinor: 0,
};
const addOn = { ...main, kind: "add_on" as const, title: "Brush Kit", amountMinor: 2000 };

const open = {
  status: "open" as const,
  checkoutId: null,
  orderBump: bump,
  items: [main],
};

describe("checkout order bump", () => {
  it("shows the offer only on an open session for the chosen plan", () => {
    expect(visibleOrderBump(open, { sessionMatchesPlan: true })).toBe(bump);
    expect(visibleOrderBump(open, { sessionMatchesPlan: false })).toBeNull();
    expect(
      visibleOrderBump({ ...open, checkoutId: "ch_1" }, { sessionMatchesPlan: true }),
    ).toBeNull();
    expect(
      visibleOrderBump({ ...open, status: "completed" }, { sessionMatchesPlan: true }),
    ).toBeNull();
    expect(
      visibleOrderBump({ ...open, orderBump: null }, { sessionMatchesPlan: true }),
    ).toBeNull();
  });

  it("marks a special price and falls back to the default headline", () => {
    expect(orderBumpOnSpecial(bump)).toBe(true);
    expect(orderBumpOnSpecial({ ...bump, amountMinor: 3000 })).toBe(false);
    const fallback = ({ product }: { product: string }) => `Add ${product}`;
    expect(orderBumpHeadline(bump, fallback)).toBe("Add Brush Kit");
    expect(orderBumpHeadline({ ...bump, headline: "  " }, fallback)).toBe("Add Brush Kit");
    expect(orderBumpHeadline({ ...bump, headline: "Yes, add it" }, fallback)).toBe(
      "Yes, add it",
    );
  });

  it("lists items only when the order has more than one", () => {
    expect(summaryItemLines(open)).toEqual([]);
    expect(summaryItemLines({ ...open, items: [main, addOn] })).toEqual([main, addOn]);
  });

  it("recognises a start refused over the add-on", () => {
    expect(
      orderBumpErrorReason({
        code: "conflict",
        details: { reason: "order_bump_already_owned" },
      }),
    ).toBe("order_bump_already_owned");
    expect(
      orderBumpErrorReason({ details: { reason: "order_bump_unavailable" } }),
    ).toBe("order_bump_unavailable");
    expect(orderBumpErrorReason({ details: { reason: "coupon_expired" } })).toBeNull();
    expect(orderBumpErrorReason(null)).toBeNull();
  });
});
