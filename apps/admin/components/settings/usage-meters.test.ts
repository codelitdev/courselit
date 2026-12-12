import { describe, expect, it } from "bun:test";
import {
  formatBytes,
  limitNearlyUsed,
  trialMarketingNote,
  usageLabel,
  usageShare,
} from "./usage-meters";

const MB = 1024 * 1024;
const storage = (used: number | null, allowed: number | null) => ({
  key: "storage_bytes" as const,
  used,
  allowed,
  resetsAt: null,
});

describe("usage meters", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(1.5 * MB)).toBe("1.5 MB");
    expect(formatBytes(500 * MB)).toBe("500 MB");
    expect(formatBytes(20 * 1024 * MB)).toBe("20 GB");
  });

  it("labels used, allowed, unlimited and unknown", () => {
    expect(usageLabel(storage(120 * MB, 500 * MB))).toBe("120 MB of 500 MB");
    expect(usageLabel(storage(null, null))).toBe("Unlimited");
    expect(usageLabel(storage(null, 500 * MB))).toBe("500 MB included");
    expect(
      usageLabel({
        key: "marketing_emails_month",
        used: null,
        allowed: 0,
        resetsAt: null,
      }),
    ).toBe("Not included");
    expect(
      usageLabel({
        key: "marketing_emails_month",
        used: 8500,
        allowed: 10000,
        resetsAt: null,
      }),
    ).toBe("8,500 of 10,000");
  });

  it("flags a limit at 80%", () => {
    expect(usageShare(storage(400 * MB, 500 * MB))).toBe(0.8);
    expect(limitNearlyUsed([storage(100 * MB, 500 * MB)])).toBeNull();
    expect(limitNearlyUsed([storage(400 * MB, 500 * MB)])?.key).toBe("storage_bytes");
    expect(limitNearlyUsed([storage(400 * MB, null)])).toBeNull();
  });
});

describe("trialMarketingNote (#1080)", () => {
  const email = (allowed: number | null) => ({
    key: "marketing_emails_month" as const,
    used: 1,
    allowed,
    resetsAt: null,
  });

  it("says sending waits for a paid plan only when the trial includes none", () => {
    expect(trialMarketingNote(email(0), true)).toMatch(/starts with a paid plan/);
  });

  it("says nothing when the trial includes some marketing email", () => {
    expect(trialMarketingNote(email(100), true)).toBeNull();
    expect(trialMarketingNote(email(null), true)).toBeNull();
  });

  it("says nothing outside a trial or under the storage meter", () => {
    expect(trialMarketingNote(email(0), false)).toBeNull();
    expect(trialMarketingNote(storage(0, 0), true)).toBeNull();
  });
});
