import { createPlatformError, type PlatformError } from "@codelitdev/platform";

/**
 * Rate limits that tell the caller how long to wait (#1017). A limited
 * request answers 429 with a `Retry-After` header in seconds, and the error's
 * `details` carry the same `retryAfterSeconds` plus a `reason`, so a UI can say
 * "try again in N seconds" without parsing headers.
 *
 * Upstream candidate: `retryAfterHeaders` belongs in `@codelitdev/platform`'s
 * `toPublicHttpError` (return `headers` alongside `status` and `body`), and
 * `mirrorBetterAuthRetryAfter` in `@codelitdev/oauth-server-kit/express`.
 */

type DetailValue = string | number | boolean | null;

/** Whole seconds from `nowMs` until `untilMs`, never less than 1. */
export function secondsUntil(untilMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
}

/**
 * Seconds until a sliding window has room again. `timestampsAsc` are the
 * counted events inside the window, oldest first; once `length - limit + 1`
 * of them have left the window the next request fits under `limit`.
 */
export function windowRetryAfterSeconds(
  timestampsAsc: readonly Date[],
  limit: number,
  windowMs: number,
  now: Date,
): number {
  const index = Math.max(0, timestampsAsc.length - limit);
  const leaving = timestampsAsc[index];
  if (!leaving) return 1;
  return secondsUntil(leaving.getTime() + windowMs, now.getTime());
}

/** A `rate_limited` error that says why and how long to wait. */
export function rateLimitedError(
  reason: string,
  retryAfterSeconds: number,
  extra: Record<string, DetailValue> = {},
): PlatformError {
  return createPlatformError("rate_limited", {
    safeDetails: { ...extra, reason, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) },
  });
}

/** The `Retry-After` header for a rate-limited error that knows its wait. */
export function retryAfterHeaders(
  error: Pick<PlatformError, "code" | "safeDetails">,
): Record<string, string> | undefined {
  if (error.code !== "rate_limited") return undefined;
  const seconds = error.safeDetails?.retryAfterSeconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? { "Retry-After": String(Math.ceil(seconds)) }
    : undefined;
}

/**
 * Better Auth answers its own 429s with a non-standard `X-Retry-After`
 * header. Mirror it to the standard `Retry-After` so clients and proxies that
 * only know the standard header see the wait too.
 */
export function mirrorBetterAuthRetryAfter<
  Res extends { setHeader(name: string, value: number | string | readonly string[]): unknown },
>(res: Res): Res {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    const result = setHeader(name, value);
    if (name.toLowerCase() === "x-retry-after") setHeader("Retry-After", value);
    return result;
  }) as Res["setHeader"];
  return res;
}

/** Seconds left in a fixed one-minute bucket (the global per-IP limiter). */
export function fixedWindowRetryAfterSeconds(nowMs: number, windowMs = 60_000): number {
  return secondsUntil((Math.floor(nowMs / windowMs) + 1) * windowMs, nowMs);
}
