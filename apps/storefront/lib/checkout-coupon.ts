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
  "coupon_trial_unsupported",
  "coupon_below_minimum",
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

/**
 * Whether trying a code on a checkout waits for the learner to sign in.
 * `trial` is what the checkout says about its free trial. A code doesn't
 * combine with a trial, and the trial comes first while the learner still
 * has theirs. While the trial is only advertised (nobody is signed in yet,
 * or the check is still running) it isn't known whose trial it is, so a
 * code from a link or another plan waits rather than costing the learner
 * their trial. Once the learner is known it applies, or is refused with
 * the reason, as usual.
 */
export function couponWaitsForSignIn(trial: { kind: string }): boolean {
  return trial.kind === "advertised";
}

/**
 * Which code to try on a checkout session the learner hasn't had a code
 * tried on yet: the one they asked for on another plan, or else one a shared
 * link left behind. Each session is tried once, and never once it has a
 * code or the learner has moved on to paying.
 */
export function couponToApply(input: {
  session: {
    id: string;
    status: string;
    checkoutId?: string | null;
    coupon: unknown;
  };
  wantedCode: string | null;
  linkCode: string | null;
  tried: ReadonlySet<string>;
}): { code: string; fromLink: boolean } | null {
  const { session } = input;
  if (session.coupon || session.status !== "open" || session.checkoutId) return null;
  if (input.tried.has(session.id)) return null;
  if (input.wantedCode) return { code: input.wantedCode, fromLink: false };
  if (input.linkCode) return { code: input.linkCode, fromLink: true };
  return null;
}

/**
 * Whether a refused code from a link should be forgotten, so it doesn't get
 * in the way of the next checkout. A rate limit says nothing about the code,
 * and a code refused only because a free trial is on offer may still fit a
 * checkout without one.
 */
export function forgetsLinkCoupon(reason: CouponErrorReason | null): boolean {
  return reason !== "rate_limited" && reason !== "coupon_trial_unsupported";
}
