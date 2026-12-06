import { describe, expect, it } from "bun:test";
import { ANALYTICS_RANGES, formatGrowth, formatMinorCurrency } from "./analytics";

describe("analytics", () => {
  it("offers main's reporting periods in order", () => {
    expect(ANALYTICS_RANGES.map((range) => range.value)).toEqual([
      "1d",
      "7d",
      "30d",
      "90d",
      "1y",
      "lifetime",
    ]);
  });

  it("formats minor units as money", () => {
    const usd = formatMinorCurrency(1250, "USD");
    expect(usd).toContain("12.50");
    expect(formatMinorCurrency(0, "INR")).toContain("0.00");
    // Yen have no decimals: 1250 is ¥1,250, not ¥12.50.
    expect(formatMinorCurrency(1250, "JPY")).toContain("1,250");
    expect(formatMinorCurrency(1250, "JPY")).not.toContain(".");
  });

  it("calls a figure new when the previous period had nothing to compare with", () => {
    expect(formatGrowth(null)).toBe("New this period");
  });

  it("says nothing changed rather than 0%", () => {
    expect(formatGrowth(0)).toBe("No change from previous period");
  });

  it("signs growth and shows a fall as negative", () => {
    expect(formatGrowth(100)).toBe("+100% from previous period");
    expect(formatGrowth(12.5)).toBe("+12.5% from previous period");
    expect(formatGrowth(-50)).toBe("-50% from previous period");
  });
});
