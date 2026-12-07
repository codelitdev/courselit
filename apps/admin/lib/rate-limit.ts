/**
 * Rate-limited requests (HTTP 429) name their wait in a `Retry-After` header
 * (seconds) and, for CourseLit's own errors, in `details.retryAfterSeconds`.
 * These helpers turn that into "Try again in N seconds." copy (#1017).
 */

type ErrorBody = { details?: { retryAfterSeconds?: unknown } | null } | null | undefined;

/**
 * The wait a 429 asks for, in whole seconds, or null when the response is not
 * rate limited or names no usable wait. The body's `retryAfterSeconds` wins
 * over the header; a header given as an HTTP date is read relative to `now`.
 */
export function retryAfterSeconds(
  response: { status: number; headers: { get(name: string): string | null } },
  body?: ErrorBody,
  now: number = Date.now(),
): number | null {
  if (response.status !== 429) return null;
  const fromBody = body?.details?.retryAfterSeconds;
  if (typeof fromBody === "number" && Number.isFinite(fromBody) && fromBody > 0) {
    return Math.ceil(fromBody);
  }
  const header =
    response.headers.get("retry-after") ?? response.headers.get("x-retry-after");
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return seconds > 0 ? seconds : null;
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  const seconds = Math.ceil((date - now) / 1000);
  return seconds > 0 ? seconds : null;
}

/** "45 seconds", "3 minutes", "2 hours": the wait in its largest whole unit, rounded up. */
export function formatWait(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`;
  if (whole < 120) return unit(whole, "second");
  if (whole < 2 * 3600) return unit(Math.ceil(whole / 60), "minute");
  return unit(Math.ceil(whole / 3600), "hour");
}

/** The message for a rate-limited attempt, with the wait when it is known. */
export function tooManyAttemptsMessage(seconds: number | null): string {
  return seconds && seconds > 0
    ? `Too many attempts. Try again in ${formatWait(seconds)}.`
    : "Too many attempts. Please wait a moment and try again.";
}

/**
 * Why the account can't create another school today, with when it can. The
 * limit only stops scripted sign-ups; anyone who needs more is asked to write.
 */
export function schoolCreationLimitMessage(
  seconds: number | null,
  limit?: number | null,
): string {
  const count = limit && limit > 0 ? `${limit} schools` : "the most schools allowed";
  const wait = seconds && seconds > 0 ? ` Try again in ${formatWait(seconds)}.` : "";
  return (
    `You've created ${count} in the last 24 hours, the daily limit that keeps ` +
    `automated sign-ups out.${wait} Setting up many brands or clients at once? ` +
    "Contact support."
  );
}

/** Whole seconds left until `until` (epoch ms), 0 once it has passed. */
export function secondsLeft(until: number | null, now: number = Date.now()): number {
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * The message for a failed request when it was rate limited, else null. A
 * reached school creation limit explains the limit; anything else asks to
 * wait.
 */
export function rateLimitErrorMessage(error: {
  status: number;
  reason: string | null;
  retryAfterSeconds: number | null;
  limit?: number | null;
}): string | null {
  if (error.status !== 429) return null;
  return error.reason === "school_creation_limit"
    ? schoolCreationLimitMessage(error.retryAfterSeconds, error.limit)
    : tooManyAttemptsMessage(error.retryAfterSeconds);
}
