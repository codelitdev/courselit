import { describe, expect, it } from "bun:test";
import { ENGLISH_AUTH_TEXT } from "./login-methods";
import {
  codeAlreadySentTo,
  RateLimitedError,
  rateLimitedMessage,
  retryAfterSeconds,
  secondsLeft,
} from "./rate-limit";

const response = (status: number, headers: Record<string, string> = {}) => ({
  status,
  headers: new Headers(headers),
});

describe("retryAfterSeconds", () => {
  it("prefers the error details, then the Retry-After header", () => {
    expect(
      retryAfterSeconds(response(429, { "retry-after": "60" }), {
        details: { retryAfterSeconds: 29.2 },
      }),
    ).toBe(30);
    expect(retryAfterSeconds(response(429, { "retry-after": "45" }), null)).toBe(45);
  });

  it("is null when the response isn't a 429 or names no usable wait", () => {
    expect(retryAfterSeconds(response(400, { "retry-after": "45" }))).toBeNull();
    expect(retryAfterSeconds(response(429))).toBeNull();
    expect(retryAfterSeconds(response(429, { "retry-after": "later" }))).toBeNull();
  });
});

describe("rateLimitedMessage", () => {
  it("says the wait in seconds, then minutes from two minutes on", () => {
    expect(rateLimitedMessage(ENGLISH_AUTH_TEXT, 1)).toBe(
      "Too many attempts. Try again in 1 second.",
    );
    expect(rateLimitedMessage(ENGLISH_AUTH_TEXT, 30)).toBe(
      "Too many attempts. Try again in 30 seconds.",
    );
    expect(rateLimitedMessage(ENGLISH_AUTH_TEXT, 1_201)).toBe(
      "Too many attempts. Try again in 21 minutes.",
    );
  });

  it("falls back to the plain message when the wait is unknown", () => {
    expect(rateLimitedMessage(ENGLISH_AUTH_TEXT, null)).toBe(
      ENGLISH_AUTH_TEXT.rateLimited,
    );
  });
});

describe("RateLimitedError", () => {
  it("carries the message to show and the wait", () => {
    const error = new RateLimitedError("Too many attempts.", 12);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("Too many attempts.");
    expect(error.retryAfterSeconds).toBe(12);
  });
});

describe("secondsLeft", () => {
  it("counts down to zero", () => {
    expect(secondsLeft(null, 0)).toBe(0);
    expect(secondsLeft(5_000, 100)).toBe(5);
    expect(secondsLeft(5_000, 6_000)).toBe(0);
  });
});

describe("codeAlreadySentTo (#1081)", () => {
  it("is true for the address the last code went to, ignoring case and spaces", () => {
    expect(codeAlreadySentTo("a@b.com", "a@b.com")).toBe(true);
    expect(codeAlreadySentTo(" A@B.com ", "a@b.com")).toBe(true);
  });

  it("is false for another address or before any code was sent", () => {
    expect(codeAlreadySentTo("c@b.com", "a@b.com")).toBe(false);
    expect(codeAlreadySentTo("a@b.com", null)).toBe(false);
  });
});
