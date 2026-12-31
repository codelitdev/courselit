import { timingSafeEqual } from "node:crypto";

/** Carries `STOREFRONT_REVALIDATE_SECRET` on the storefront's own reads. */
export const STOREFRONT_HEADER = "x-courselit-storefront";

/** Requests a minute for the storefront's cache-filling reads, for all schools
 * together. One visitor asking for made-up addresses can use it up, but pages
 * already cached keep being served. */
export const STOREFRONT_REQUESTS_PER_MINUTE = 10_000;

/** Whether a request is the storefront filling its cache, not a visitor. */
export function isStorefrontRequest(
  given: string | string[] | undefined,
  secret = process.env.STOREFRONT_REVALIDATE_SECRET,
): boolean {
  const expected = secret?.trim();
  if (!expected || typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
