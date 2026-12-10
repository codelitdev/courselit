import { describe, expect, it } from "bun:test";
import {
  activeShare,
  ANALYTICS_RANGES,
  formatAxisCurrency,
  formatGrowth,
  formatMinorCurrency,
  formatRate,
  formatWeekLabel,
  salesAxisTicks,
} from "./analytics";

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

describe("salesAxisTicks", () => {
  const labels = (ticks: number[], currency: string) =>
    ticks.map((tick) => formatAxisCurrency(tick, currency));

  it("gives a 0 to 4 axis when there were no sales", () => {
    expect(salesAxisTicks(0, "USD")).toEqual([0, 100, 200, 300, 400]);
    expect(labels(salesAxisTicks(0, "USD"), "USD")).toEqual(["$0", "$1", "$2", "$3", "$4"]);
  });

  it("never repeats a tick for tiny amounts", () => {
    const ticks = salesAxisTicks(1, "USD");
    expect(ticks).toEqual([0, 100]);
    const formatted = labels(ticks, "USD");
    expect(new Set(formatted).size).toBe(formatted.length);
  });

  it("steps in nice whole currency units", () => {
    expect(salesAxisTicks(12_345, "USD")).toEqual([0, 5_000, 10_000, 15_000]);
    expect(salesAxisTicks(1_000, "USD")).toEqual([0, 500, 1_000]);
    expect(salesAxisTicks(950, "JPY")).toEqual([0, 500, 1_000]);
    expect(salesAxisTicks(3, "JPY")).toEqual([0, 1, 2, 3]);
  });

  it("covers the highest value", () => {
    for (const max of [1, 7, 99, 101, 2_500, 987_654]) {
      const ticks = salesAxisTicks(max, "USD");
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(max);
      expect(new Set(labels(ticks, "USD")).size).toBe(ticks.length);
    }
  });

  it("ignores bad input", () => {
    expect(salesAxisTicks(Number.NaN, "USD")).toEqual([0, 100, 200, 300, 400]);
  });
});

describe("community analytics formatting", () => {
  it("formats churn and other shares as percents", () => {
    expect(formatRate(null)).toBe("—");
    expect(formatRate(0)).toBe("0%");
    expect(formatRate(0.1667)).toBe("16.7%");
    expect(formatRate(1)).toBe("100%");
  });

  it("labels a week by the day it starts, in UTC", () => {
    expect(formatWeekLabel("2026-03-09")).toContain("09");
  });

  it("says what share of members were active", () => {
    expect(activeShare(3, 12)).toBe("25% of 12 members");
    expect(activeShare(0, 0)).toBeNull();
    // Members who have since left can still have been active.
    expect(activeShare(5, 4)).toBe("100% of 4 members");
  });
});
