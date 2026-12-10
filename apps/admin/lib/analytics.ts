import { currencyExponent, formatMoney } from "@courselit/api-contract/money";

/**
 * Reporting periods and money formatting shared by the school dashboard,
 * product analytics and the products list. The periods match main.
 */

export type AnalyticsRange = "1d" | "7d" | "30d" | "90d" | "1y" | "lifetime";

export const ANALYTICS_RANGES: Array<{ value: AnalyticsRange; label: string }> = [
  { value: "1d", label: "1 day" },
  { value: "7d", label: "1 week" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "1y", label: "1 year" },
  { value: "lifetime", label: "Lifetime" },
];

/** An amount in the currency's minor unit: 1250 USD is "$12.50", 1250 JPY is "¥1,250". */
export function formatMinorCurrency(amountMinor: number, currency: string): string {
  return formatMoney(amountMinor, currency);
}

/**
 * The comparison line under a dashboard figure. `growth` is the API's percent
 * change from the previous period, null when that period had nothing to
 * compare with: a first sale is "New", not "+100%".
 */
export function formatGrowth(growth: number | null): string {
  if (growth === null) return "New this period";
  if (growth === 0) return "No change from previous period";
  return `${growth > 0 ? "+" : ""}${growth}% from previous period`;
}

/** A sales axis tick: whole currency units, so "$1", never "$0.01" or "$1.00". */
export function formatAxisCurrency(amountMinor: number, currency: string): string {
  return formatMoney(amountMinor, currency, { compact: true });
}

function niceStep(rough: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / magnitude;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * magnitude;
}

/**
 * Y-axis ticks for a sales chart, in the minor unit, ascending from 0. The step
 * is a "nice" whole number of currency units (1, 2, 5 × 10ⁿ), so ticks never
 * repeat after formatting, even when sales are tiny. With no sales at all the
 * axis still reads 0 to `count` units rather than collapsing.
 */
export function salesAxisTicks(maxMinor: number, currency: string, count = 4): number[] {
  const unit = 10 ** currencyExponent(currency);
  const max = Number.isFinite(maxMinor) && maxMinor > 0 ? maxMinor : 0;
  const step = max === 0 ? unit : Math.max(unit, niceStep(max / count) || unit);
  const steps = max === 0 ? count : Math.max(1, Math.ceil(max / step));
  return Array.from({ length: steps + 1 }, (_, index) => index * step);
}

/** A share from 0 to 1 as a percent with up to one decimal: 0.1667 is "16.7%". */
export function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  return `${Number((rate * 100).toFixed(1))}%`;
}

/** The label of a week in a weekly chart: the day it starts, e.g. "09 Mar". */
export function formatWeekLabel(weekStart: string): string {
  return new Date(`${weekStart}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * What share of the members now an active-member count is, for the line under
 * the figure; null without members.
 */
export function activeShare(active: number, members: number): string | null {
  if (members <= 0) return null;
  return `${formatRate(Math.min(active / members, 1))} of ${members.toLocaleString()} members`;
}
