import { describe, expect, it } from "bun:test";
import type { PlanOrderBump } from "@courselit/api-contract";
import {
  canHaveOrderBump,
  defaultOrderBumpHeadline,
  orderBumpErrorMessage,
  orderBumpTakeRateDetail,
  orderBumpTakeRateText,
  orderBumpSummary,
  orderBumpUnavailableText,
} from "./order-bump";

const bump: PlanOrderBump = {
  id: "cof_1",
  addOnProductId: "prd_1",
  addOnProductTitle: "Workbook",
  addOnPlanId: "pln_1",
  listAmountMinor: 2500,
  specialAmountMinor: 1900,
  amountMinor: 1900,
  headline: null,
  description: null,
  enabled: true,
  available: true,
  unavailableReason: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
};

describe("order bump helpers", () => {
  it("allows offers on active one-time plans only", () => {
    expect(canHaveOrderBump({ kind: "one_time", status: "active" })).toBe(true);
    expect(canHaveOrderBump({ kind: "one_time", status: "archived" })).toBe(false);
    expect(canHaveOrderBump({ kind: "subscription", status: "active" })).toBe(false);
    expect(canHaveOrderBump({ kind: "free", status: "active" })).toBe(false);
  });

  it("summarises an offer with what the learner pays and its state", () => {
    expect(orderBumpSummary(bump, "USD")).toEqual({
      label: "Workbook, $19.00",
      state: "live",
    });
    expect(orderBumpSummary({ ...bump, enabled: false }, "USD").state).toBe("paused");
    expect(
      orderBumpSummary(
        {
          ...bump,
          available: false,
          unavailableReason: "add_on_unavailable",
          amountMinor: null,
        },
        "USD",
      ),
    ).toEqual({ label: "Workbook", state: "unavailable" });
  });

  it("explains why an offer isn't shown", () => {
    expect(orderBumpUnavailableText("community_requires_approval")).toContain(
      "approves new members",
    );
    expect(orderBumpUnavailableText(null)).toBeNull();
  });

  it("maps API refusals to readable copy", () => {
    expect(orderBumpErrorMessage("order_bump_same_product")).toContain(
      "different product",
    );
    expect(orderBumpErrorMessage("something_else")).toBeNull();
    expect(orderBumpErrorMessage(null)).toBeNull();
  });

  it("shows the default headline in the school's language", () => {
    expect(defaultOrderBumpHeadline("en", "Workbook")).toBe(
      "Add Workbook to your order",
    );
    expect(defaultOrderBumpHeadline("de", "Workbook")).toBe(
      "Füge Workbook zu deiner Bestellung hinzu",
    );
    expect(defaultOrderBumpHeadline("xx", "Workbook")).toBe(
      "Add Workbook to your order",
    );
  });
});

describe("order bump take rate", () => {
  it("shows a whole percentage, or a dash when never shown", () => {
    expect(orderBumpTakeRateText(0.25)).toBe("25%");
    expect(orderBumpTakeRateText(1 / 3)).toBe("33%");
    expect(orderBumpTakeRateText(0)).toBe("0%");
    expect(orderBumpTakeRateText(null)).toBe("—");
  });

  it("explains the counts behind it", () => {
    expect(orderBumpTakeRateDetail({ shown: 12, taken: 3 })).toBe(
      "3 of 12 checkouts that showed it",
    );
    expect(orderBumpTakeRateDetail({ shown: 1, taken: 1 })).toBe(
      "1 of 1 checkout that showed it",
    );
    expect(orderBumpTakeRateDetail({ shown: 0, taken: 0 })).toBe(
      "Not shown at checkout in this period",
    );
  });
});
