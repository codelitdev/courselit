import { describe, expect, it } from "bun:test";
import { createPlatformError } from "@codelitdev/platform";
import { emailCodeWait } from "./learner-sign-in.js";
import {
  fixedWindowRetryAfterSeconds,
  mirrorBetterAuthRetryAfter,
  rateLimitedError,
  retryAfterHeaders,
  secondsUntil,
  windowRetryAfterSeconds,
} from "./rate-limit-retry.js";

const NOW = new Date("2026-03-01T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MINUTE = 60_000;

describe("secondsUntil", () => {
  it("rounds up to whole seconds and never answers less than 1", () => {
    expect(secondsUntil(NOW.getTime() + 1_500, NOW.getTime())).toBe(2);
    expect(secondsUntil(NOW.getTime() + 30_000, NOW.getTime())).toBe(30);
    expect(secondsUntil(NOW.getTime() - 5_000, NOW.getTime())).toBe(1);
  });
});

describe("windowRetryAfterSeconds", () => {
  it("waits for the oldest event when the window is exactly full", () => {
    const times = [ago(50 * MINUTE), ago(20 * MINUTE), ago(1 * MINUTE)];
    expect(windowRetryAfterSeconds(times, 3, 60 * MINUTE, NOW)).toBe(10 * 60);
  });

  it("waits for enough events to leave when the window is over full", () => {
    const times = [ago(50 * MINUTE), ago(40 * MINUTE), ago(20 * MINUTE)];
    // Limit 2: two must leave, so the wait ends when the second oldest does.
    expect(windowRetryAfterSeconds(times, 2, 60 * MINUTE, NOW)).toBe(20 * 60);
  });

  it("answers 1 when nothing is counted", () => {
    expect(windowRetryAfterSeconds([], 3, 60 * MINUTE, NOW)).toBe(1);
  });
});

describe("rateLimitedError and retryAfterHeaders", () => {
  it("puts the reason and whole seconds in the details and the header", () => {
    const error = rateLimitedError("school_creation_limit", 12.2, { limit: 10 });
    expect(error).toMatchObject({
      code: "rate_limited",
      safeDetails: { reason: "school_creation_limit", retryAfterSeconds: 13, limit: 10 },
    });
    expect(retryAfterHeaders(error)).toEqual({ "Retry-After": "13" });
  });

  it("adds no header when the wait is unknown or the error is not a rate limit", () => {
    expect(retryAfterHeaders(createPlatformError("rate_limited"))).toBeUndefined();
    expect(
      retryAfterHeaders(
        createPlatformError("conflict", { safeDetails: { retryAfterSeconds: 5 } }),
      ),
    ).toBeUndefined();
  });
});

describe("emailCodeWait", () => {
  it("allows a code when none was sent recently", () => {
    expect(emailCodeWait([], NOW)).toBeNull();
    expect(emailCodeWait([ago(MINUTE)], NOW)).toBeNull();
  });

  it("asks for the rest of the 30-second cooldown right after a code", () => {
    expect(emailCodeWait([ago(10_000)], NOW)).toMatchObject({
      code: "rate_limited",
      safeDetails: { reason: "sign_in_code_cooldown", retryAfterSeconds: 20 },
    });
  });

  it("waits for the hourly window once five codes were sent", () => {
    const sent = [40, 30, 20, 10, 5].map((minutes) => ago(minutes * MINUTE));
    expect(emailCodeWait(sent, NOW)).toMatchObject({
      safeDetails: { reason: "sign_in_code_limit", retryAfterSeconds: 20 * 60, limit: 5 },
    });
  });

  it("never asks for less than the cooldown, even at the hourly limit", () => {
    const sent = [59.9, 30, 20, 10, 0.1].map((minutes) => ago(minutes * MINUTE));
    expect(emailCodeWait(sent, NOW)).toMatchObject({
      safeDetails: { reason: "sign_in_code_limit", retryAfterSeconds: 24 },
    });
  });
});

describe("mirrorBetterAuthRetryAfter", () => {
  it("copies Better Auth's X-Retry-After to the standard Retry-After", () => {
    const headers = new Map<string, unknown>();
    const res = {
      setHeader(name: string, value: unknown) {
        headers.set(name, value);
        return this;
      },
    };
    mirrorBetterAuthRetryAfter(res);
    res.setHeader("content-type", "application/json");
    res.setHeader("x-retry-after", "42");
    expect(headers.get("x-retry-after")).toBe("42");
    expect(headers.get("Retry-After")).toBe("42");
    expect(headers.has("Retry-After") && headers.size).toBe(3);
  });
});

describe("fixedWindowRetryAfterSeconds", () => {
  it("counts the seconds left in the current minute", () => {
    expect(fixedWindowRetryAfterSeconds(Date.UTC(2026, 2, 1, 10, 0, 15))).toBe(45);
    expect(fixedWindowRetryAfterSeconds(Date.UTC(2026, 2, 1, 10, 0, 59, 500))).toBe(1);
  });
});
