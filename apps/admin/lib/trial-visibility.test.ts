import { describe, expect, it } from "bun:test";
import {
  customersQuery,
  formatTrialConversionRate,
  formatTrialDate,
  matchesMemberFilter,
  memberFilterParams,
  trialBadgeText,
  trialConvertedText,
  trialStats,
} from "./trial-visibility";

const options = { now: new Date("2026-12-11T12:00:00Z"), locale: "en-GB", timeZone: "UTC" };

describe("formatTrialDate", () => {
  it("shows day and month in the current year", () => {
    expect(formatTrialDate("2026-12-16T10:00:00Z", options)).toBe("16 Dec");
  });

  it("adds the year when the trial ends next year", () => {
    expect(formatTrialDate("2027-01-05T10:00:00Z", options)).toBe("5 Jan 2027");
  });

  it("is null for an invalid date", () => {
    expect(formatTrialDate("not a date", options)).toBeNull();
  });
});

describe("trialBadgeText", () => {
  it("shows the end date on a trialing row", () => {
    expect(
      trialBadgeText({ trialing: true, trialEndsAt: "2026-12-16T10:00:00Z" }, options),
    ).toBe("Trial · ends 16 Dec");
  });

  it("falls back to Trial without an end date", () => {
    expect(trialBadgeText({ trialing: true, trialEndsAt: null }, options)).toBe("Trial");
    expect(trialBadgeText({ trialing: true, trialEndsAt: "bad" }, options)).toBe("Trial");
  });

  it("is null when the row isn't trialing or has no trial fields", () => {
    expect(
      trialBadgeText({ trialing: false, trialEndsAt: "2026-12-16T10:00:00Z" }, options),
    ).toBeNull();
    expect(trialBadgeText({}, options)).toBeNull();
  });
});

describe("trialConvertedText", () => {
  it("marks a converted row", () => {
    expect(
      trialConvertedText({ trialing: false, trialConvertedAt: "2026-12-01T00:00:00Z" }),
    ).toBe("Converted from trial");
  });

  it("is null without a conversion, or while still trialing", () => {
    expect(trialConvertedText({ trialing: false, trialConvertedAt: null })).toBeNull();
    expect(trialConvertedText({})).toBeNull();
    expect(
      trialConvertedText({ trialing: true, trialConvertedAt: "2026-12-01T00:00:00Z" }),
    ).toBeNull();
  });
});

describe("customersQuery", () => {
  it("builds the page query", () => {
    expect(customersQuery({ page: 2, limit: 25 })).toBe("page=2&limit=25");
  });

  it("adds the search and the trialing filter", () => {
    expect(customersQuery({ page: 1, limit: 25, search: "ana", trialing: true })).toBe(
      "page=1&limit=25&q=ana&trialing=true",
    );
  });

  it("leaves trialing out when the filter is off", () => {
    expect(customersQuery({ page: 1, limit: 25, trialing: false })).not.toContain("trialing");
  });
});

describe("memberFilterParams", () => {
  it("sends nothing for all", () => {
    expect(memberFilterParams("all")).toEqual({});
  });

  it("sends trialing=true without a status for the trial filter", () => {
    expect(memberFilterParams("trialing")).toEqual({ trialing: "true" });
  });

  it("sends status filters as status", () => {
    expect(memberFilterParams("pending")).toEqual({ status: "pending" });
  });
});

describe("matchesMemberFilter", () => {
  it("keeps everyone under all", () => {
    expect(matchesMemberFilter({ status: "rejected" }, "all")).toBe(true);
  });

  it("keeps only active trialing members under the trial filter", () => {
    expect(matchesMemberFilter({ status: "active", trialing: true }, "trialing")).toBe(true);
    expect(matchesMemberFilter({ status: "active", trialing: false }, "trialing")).toBe(false);
    expect(matchesMemberFilter({ status: "rejected", trialing: true }, "trialing")).toBe(false);
  });

  it("matches status filters by status", () => {
    expect(matchesMemberFilter({ status: "active" }, "active")).toBe(true);
    expect(matchesMemberFilter({ status: "active" }, "pending")).toBe(false);
  });
});

describe("trialStats", () => {
  it("is null when no trial started or converted", () => {
    expect(
      trialStats({ trialsStarted: 0, trialsConverted: 0, trialConversionRate: null }),
    ).toBeNull();
    expect(trialStats({})).toBeNull();
    expect(trialStats(null)).toBeNull();
  });

  it("shows the figures when trials started", () => {
    expect(
      trialStats({ trialsStarted: 10, trialsConverted: 0, trialConversionRate: 0 }),
    ).toEqual({ started: 10, converted: 0, conversionRate: 0 });
  });

  it("shows the figures when only conversions happened in the period", () => {
    expect(
      trialStats({ trialsStarted: 0, trialsConverted: 2, trialConversionRate: null }),
    ).toEqual({ started: 0, converted: 2, conversionRate: null });
  });
});

describe("formatTrialConversionRate", () => {
  it("formats a fraction as a whole percent", () => {
    expect(formatTrialConversionRate(0.4166)).toBe("42%");
    expect(formatTrialConversionRate(0)).toBe("0%");
    expect(formatTrialConversionRate(1)).toBe("100%");
  });

  it("shows a dash when there's no rate", () => {
    expect(formatTrialConversionRate(null)).toBe("—");
    expect(formatTrialConversionRate(undefined)).toBe("—");
    expect(formatTrialConversionRate(Number.NaN)).toBe("—");
  });
});
