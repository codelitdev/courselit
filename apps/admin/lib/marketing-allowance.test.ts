import { describe, expect, it } from "bun:test";
import type { LimitUsage } from "@/components/settings/usage-meters";
import { broadcastAllowanceWarning, broadcastWaitingNotice } from "./marketing-allowance";

const usage = (used: number | null, allowed: number | null): LimitUsage => ({
  key: "marketing_emails_month",
  used,
  allowed,
  resetsAt: "2027-01-01T00:00:00.000Z",
});

describe("broadcastAllowanceWarning", () => {
  it("says when a broadcast is over what is left this month", () => {
    const warn = (used: number, recipients: number | null) =>
      broadcastAllowanceWarning(usage(used, 1000), { recipients });
    expect(warn(900, 100)).toBeNull();
    expect(warn(900, 101)).toContain("100 marketing emails left");
    expect(warn(900, 101)).toContain("January 1");
    expect(warn(1000, 1)).toContain("used all of this month's");
    expect(warn(1200, null)).toContain("used all of this month's");
    // The full-screen editor doesn't count recipients.
    expect(warn(900, null)).toContain("100 marketing emails left");
    expect(warn(100, null)).toBeNull();
  });

  it("doesn't warn about a broadcast scheduled for after the reset", () => {
    const at = (sendAt: string) =>
      broadcastAllowanceWarning(usage(1000, 1000), { recipients: 5, sendAt: Date.parse(sendAt) });
    expect(at("2027-01-02T00:00:00.000Z")).toBeNull();
    expect(at("2026-12-30T00:00:00.000Z")).not.toBeNull();
  });

  it("says when the plan has no marketing email, and nothing when it isn't known", () => {
    expect(broadcastAllowanceWarning(usage(null, 0), { recipients: 5 })).toContain("doesn't include");
    expect(broadcastAllowanceWarning(usage(5000, null), { recipients: 5 })).toBeNull();
    expect(broadcastAllowanceWarning(usage(null, 100), { recipients: 500 })).toBeNull();
    expect(broadcastAllowanceWarning(null, { recipients: 5 })).toBeNull();
  });
});

describe("broadcastWaitingNotice", () => {
  it("explains a broadcast held up by the allowance only", () => {
    expect(broadcastWaitingNotice(usage(1000, 1000))).toContain("January 1");
    expect(broadcastWaitingNotice(usage(0, 0))).toContain("waiting");
    expect(broadcastWaitingNotice(usage(999, 1000))).toBeNull();
    expect(broadcastWaitingNotice(usage(5000, null))).toBeNull();
    expect(broadcastWaitingNotice(null)).toBeNull();
  });
});
