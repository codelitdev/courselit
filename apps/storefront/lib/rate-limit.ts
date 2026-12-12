import type { AuthText } from "@/lib/login-methods";

/**
 * Rate-limited requests (HTTP 429) name their wait in a `Retry-After` header
 * (seconds) and in the error's `details.retryAfterSeconds` (#1017).
 */

/** A request refused for now; `retryAfterSeconds` is the wait when known. */
export class RateLimitedError extends Error {
  readonly retryAfterSeconds: number | null;
  constructor(message: string, retryAfterSeconds: number | null) {
    super(message);
    this.name = "RateLimitedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The wait a 429 asks for, in whole seconds, or null when the response is not
 * rate limited or names no usable wait. The body's `retryAfterSeconds` wins
 * over the `Retry-After` header.
 */
export function retryAfterSeconds(
  response: { status: number; headers: { get(name: string): string | null } },
  body?: { details?: { retryAfterSeconds?: unknown } | null } | null,
): number | null {
  if (response.status !== 429) return null;
  const fromBody = body?.details?.retryAfterSeconds;
  if (typeof fromBody === "number" && Number.isFinite(fromBody) && fromBody > 0) {
    return Math.ceil(fromBody);
  }
  const header = response.headers.get("retry-after")?.trim();
  if (!header || !/^\d+$/.test(header)) return null;
  const seconds = Number(header);
  return seconds > 0 ? seconds : null;
}

/** Whole seconds left until `until` (epoch ms), 0 once it has passed. */
export function secondsLeft(until: number | null, now: number = Date.now()): number {
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * "Too many attempts. Try again in N seconds." in the school's language;
 * minutes from two minutes on, and the plain message when the wait is unknown.
 */
export function rateLimitedMessage(
  text: Pick<AuthText, "rateLimited" | "rateLimitedSeconds" | "rateLimitedMinutes">,
  seconds: number | null,
): string {
  if (!seconds || seconds <= 0) return text.rateLimited;
  const whole = Math.ceil(seconds);
  return whole < 120
    ? text.rateLimitedSeconds(whole)
    : text.rateLimitedMinutes(Math.ceil(whole / 60));
}

/**
 * Whether a sign-in code was already sent to `email` (the address the last
 * code went to, `sentTo`). When asking again is rate limited, the learner
 * goes back to typing the code they already have (#1081).
 */
export function codeAlreadySentTo(email: string, sentTo: string | null): boolean {
  if (!sentTo) return false;
  return email.trim().toLowerCase() === sentTo.trim().toLowerCase();
}
