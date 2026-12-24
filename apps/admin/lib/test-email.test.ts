import { describe, expect, it } from "bun:test";
import { testEmailError } from "./test-email";

describe("testEmailError", () => {
  it("explains the daily limit", () => {
    const reached = { reason: "test_email_limit", limit: 50, remaining: 0 };
    expect(
      testEmailError(429, { details: { ...reached, retryAfterSeconds: 3 * 3600 } }),
    ).toBe(
      "Your school has sent its 50 test emails for the day. Try again in 3 hours.",
    );
    expect(testEmailError(429, { details: { ...reached, remaining: 2 } })).toBe(
      "Your school can send 50 test emails a day, one per address, and has 2 left. Send to fewer addresses.",
    );
  });

  it("asks a school without a plan to pick one", () => {
    expect(testEmailError(403, { details: { reason: "school_unavailable" } })).toBe(
      "Your school needs a plan before it can send test emails.",
    );
  });

  it("says when the plan's marketing emails are used up", () => {
    expect(
      testEmailError(429, { details: { reason: "organization_team_quota_exhausted" } }),
    ).toBe(
      "Your school has no marketing emails left on its plan, so it can't send a test.",
    );
  });

  it("passes on what else went wrong", () => {
    expect(testEmailError(429, null)).toBe(
      "You've sent too many tests for now. Try again later.",
    );
    expect(testEmailError(409, { details: { reason: "Not set up" } })).toBe(
      "Not set up",
    );
    expect(testEmailError(500, null)).toBe("Unable to send the test email.");
  });
});
