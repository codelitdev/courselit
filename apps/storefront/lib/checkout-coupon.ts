/**
 * Discount codes on the storefront. A shareable link such as
 * `/checkout?coupon=LAUNCH20` (or `?coupon=` on any page) leaves the code in a
 * cookie (see `proxy.ts`); checkout applies it automatically. The price is
 * always worked out by the API.
 */

export const COUPON_COOKIE = "courselit_coupon";
/** Long enough to browse, then buy, after following a link. */
export const COUPON_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const CODE_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

/** A code from a link, or null when it can't be a code. */
export function couponFromParam(value: string | null | undefined): string | null {
  const code = value?.trim();
  return code && CODE_PATTERN.test(code) ? code.toUpperCase() : null;
}

export function readCouponCookie(cookie: string): string | null {
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COUPON_COOKIE) {
      try {
        return couponFromParam(decodeURIComponent(rest.join("=")));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function clearCouponCookie(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${COUPON_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

export const COUPON_ERROR_REASONS = [
  "coupon_not_found",
  "coupon_disabled",
  "coupon_not_started",
  "coupon_expired",
  "coupon_used_up",
  "coupon_customer_limit_reached",
  "coupon_not_applicable",
  "coupon_gateway_unsupported",
  "rate_limited",
] as const;
export type CouponErrorReason = (typeof COUPON_ERROR_REASONS)[number];

/** Which message to show for a refused code, from the API's error body. */
export function couponErrorReason(body: unknown): CouponErrorReason | null {
  if (!body || typeof body !== "object") return null;
  const error = body as { code?: unknown; details?: { reason?: unknown } };
  const reason = error.details?.reason ?? error.code;
  return COUPON_ERROR_REASONS.includes(reason as CouponErrorReason)
    ? (reason as CouponErrorReason)
    : null;
}
