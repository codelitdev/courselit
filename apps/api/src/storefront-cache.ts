/**
 * Tells the storefront to drop a school's cached public data after staff
 * change it, so a creator who saves a price, publishes an offer or edits a
 * page sees the change on their site straight away instead of after the
 * storefront's 60-second cache (and one more stale visit) runs out.
 *
 * It is a best-effort, fire-and-forget call made after the response is
 * decided: it never delays or fails the change itself, and the storefront's
 * time-based revalidation stays as the fallback. Saves that come in a burst
 * (the setup wizard makes several requests in a row) are sent as one call per
 * school.
 *
 * Off unless both `STOREFRONT_INTERNAL_URL` and `STOREFRONT_REVALIDATE_SECRET`
 * are set; the storefront needs the same secret.
 */

export type StorefrontCache = {
  /** Asks the storefront to refetch this school's public data. `schoolId` is
   * the school's public id, the one in storefront URLs. */
  invalidateSchool(schoolId: string): void;
};

/** The storefront route that clears a school's cache. */
export const STOREFRONT_REVALIDATE_PATH = "/api/internal/revalidate";

const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_TIMEOUT_MS = 2_000;

export const disabledStorefrontCache: StorefrontCache = {
  invalidateSchool() {},
};

export type StorefrontCacheOptions = {
  url: string;
  secret: string;
  fetch?: typeof globalThis.fetch;
  debounceMs?: number;
  timeoutMs?: number;
  onError?: (error: unknown, schoolId: string) => void;
};

export function createStorefrontCache(
  options: StorefrontCacheOptions,
): StorefrontCache {
  const endpoint = `${options.url.replace(/\/+$/, "")}${STOREFRONT_REVALIDATE_PATH}`;
  const send = options.fetch ?? globalThis.fetch;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  const flush = async (schoolId: string) => {
    pending.delete(schoolId);
    try {
      const response = await send(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ schoolId }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`storefront revalidate returned ${response.status}`);
      }
    } catch (error) {
      options.onError?.(error, schoolId);
    }
  };

  return {
    invalidateSchool(schoolId) {
      if (!schoolId) return;
      // A later change in the same burst restarts the wait, so the call goes
      // out once, after the last of them.
      const existing = pending.get(schoolId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => void flush(schoolId), debounceMs);
      // Never keep the process alive just to send this.
      (timer as { unref?: () => void }).unref?.();
      pending.set(schoolId, timer);
    },
  };
}

export function createStorefrontCacheFromEnv(
  env: Record<string, string | undefined> = process.env,
  onError?: StorefrontCacheOptions["onError"],
): StorefrontCache {
  const url = env.STOREFRONT_INTERNAL_URL?.trim() ?? "";
  const secret = env.STOREFRONT_REVALIDATE_SECRET?.trim() ?? "";
  if (!url || !secret) return disabledStorefrontCache;
  return createStorefrontCache({ url, secret, onError });
}

/**
 * Whether a staff request's outcome can change what the school's public site
 * shows: any successful write. Reads never do.
 */
export function changesPublicSite(method: string, status: number): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && status < 400;
}
