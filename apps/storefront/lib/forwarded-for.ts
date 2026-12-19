/**
 * The visitor's `X-Forwarded-For` chain, for the storefront's own uncached
 * API calls made while serving them.
 *
 * The API resolves the client address by walking that chain past trusted
 * private hops (`TRUST_PROXY`), and the storefront is one of those hops.
 * Without it, every call the storefront makes counts as one client, so the
 * API's per-address limits would be shared by all visitors of all schools.
 *
 * Never send it on a fetch that Next's fetch cache keeps: request headers
 * are part of that cache key, so each visitor would get a cache of their own.
 * Reads cached with `unstable_cache` are fine: their key is chosen explicitly.
 */
export function forwardedForHeaders(
  headers: Pick<Headers, "get">,
): Record<string, string> {
  const value = headers.get("x-forwarded-for")?.trim();
  return value ? { "x-forwarded-for": value } : {};
}
