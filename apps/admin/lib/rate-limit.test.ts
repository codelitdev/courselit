import { describe, expect, it } from "bun:test";
import {
  formatWait,
  rateLimitErrorMessage,
  retryAfterSeconds,
  schoolCreationLimitMessage,
  secondsLeft,
  tooManyAttemptsMessage,
} from "./rate-limit";

const response = (status: number, headers: Record<string, string> = {}) => ({
  status,
  headers: new Headers(headers),
});

describe("retryAfterSeconds", () => {
  it("reads the wait from the error details first", () => {
    expect(
      retryAfterSeconds(response(429, { "retry-after": "99" }), {
        details: { retryAfterSeconds: 12.4 },
      }),
    ).toBe(13);
  });

  it("falls back to Retry-After, then Better Auth's X-Retry-After", () => {
    expect(retryAfterSeconds(response(429, { "retry-after": "30" }))).toBe(30);
    expect(retryAfterSeconds(response(429, { "x-retry-after": "45" }))).toBe(45);
  });

  it("reads an HTTP-date Retry-After relative to now", () => {
    const now = Date.UTC(2026, 2, 1, 10, 0, 0);
    expect(
      retryAfterSeconds(
        response(429, { "retry-after": "Sun, 01 Mar 2026 10:01:30 GMT" }),
        null,
        now,
      ),
    ).toBe(90);
  });

  it("is null for other statuses or when no usable wait is given", () => {
    expect(retryAfterSeconds(response(400, { "retry-after": "30" }))).toBeNull();
    expect(retryAfterSeconds(response(429))).toBeNull();
    expect(retryAfterSeconds(response(429, { "retry-after": "soon" }))).toBeNull();
    expect(retryAfterSeconds(response(429, { "retry-after": "0" }))).toBeNull();
  });
});

describe("formatWait", () => {
  it("uses seconds under two minutes, then minutes, then hours, rounding up", () => {
    expect(formatWait(1)).toBe("1 second");
    expect(formatWait(45)).toBe("45 seconds");
    expect(formatWait(119)).toBe("119 seconds");
    expect(formatWait(121)).toBe("3 minutes");
    expect(formatWait(3600)).toBe("60 minutes");
    expect(formatWait(4 * 3600 + 1)).toBe("5 hours");
  });
});

describe("tooManyAttemptsMessage", () => {
  it("names the wait when it is known", () => {
    expect(tooManyAttemptsMessage(42)).toBe("Too many attempts. Try again in 42 seconds.");
    expect(tooManyAttemptsMessage(null)).toBe(
      "Too many attempts. Please wait a moment and try again.",
    );
  });
});

describe("schoolCreationLimitMessage", () => {
  it("explains the daily limit and the wait", () => {
    const message = schoolCreationLimitMessage(3 * 3600, 10);
    expect(message).toContain("You've created 10 schools in the last 24 hours");
    expect(message).toContain("Try again in 3 hours.");
    expect(message).toContain("Contact support.");
  });

  it("still explains the limit without numbers", () => {
    expect(schoolCreationLimitMessage(null)).toContain("the most schools allowed");
    expect(schoolCreationLimitMessage(null)).not.toContain("Try again in");
  });
});

describe("rateLimitErrorMessage", () => {
  it("explains a school creation limit and asks to wait for anything else", () => {
    expect(
      rateLimitErrorMessage({
        status: 429,
        reason: "school_creation_limit",
        retryAfterSeconds: 60,
        limit: 10,
      }),
    ).toContain("10 schools");
    expect(
      rateLimitErrorMessage({ status: 429, reason: null, retryAfterSeconds: 5 }),
    ).toBe("Too many attempts. Try again in 5 seconds.");
    expect(
      rateLimitErrorMessage({ status: 409, reason: "subdomain_taken", retryAfterSeconds: null }),
    ).toBeNull();
  });
});

describe("secondsLeft", () => {
  it("counts down to zero", () => {
    expect(secondsLeft(null, 0)).toBe(0);
    expect(secondsLeft(10_000, 1_500)).toBe(9);
    expect(secondsLeft(10_000, 20_000)).toBe(0);
  });
});
