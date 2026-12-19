/**
 * Reads one public API URL for a cached page render.
 *
 * A 404 is an answer, not a failure: a school without Terms, a Privacy page
 * or a community asks for them on every render, so "not there" has to be
 * cached like any other result (Next's fetch cache only keeps 200s, so those
 * renders used to reach the API on every visit). Any other failure throws,
 * which keeps an outage out of the cache.
 *
 * `headers` carry the visitor's forwarded chain: the read is uncached, so
 * they never become part of a cache key.
 */
export async function loadPublicJson<T>(
  url: string,
  headers: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Public API returned ${response.status}`);
  return (await response.json()) as T;
}

/** In-flight public reads by URL, shared by every bundle of this process. */
export const publicReadsInFlight: Map<string, Promise<unknown>> = ((
  globalThis as { __courselitPublicReadsInFlight?: Map<string, Promise<unknown>> }
).__courselitPublicReadsInFlight ??= new Map());

/**
 * Runs `load` once for concurrent callers asking for the same `key`. When a
 * school's cache is cleared, every visitor rendering at that moment misses at
 * once; without this each of them would ask the API for the same data.
 */
export function shareInFlight<T>(
  key: string,
  load: () => Promise<T>,
  inFlight: Map<string, Promise<unknown>> = publicReadsInFlight,
): Promise<T> {
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;
  const started = load().finally(() => {
    if (inFlight.get(key) === started) inFlight.delete(key);
  });
  inFlight.set(key, started);
  return started;
}

/**
 * Drops the school's in-flight reads from {@link shareInFlight}, so callers
 * after a change start a fresh read instead of joining one that began before
 * it. The reads themselves finish for whoever already waits on them.
 */
export function forgetSchoolReadsInFlight(
  schoolId: string,
  inFlight: Map<string, Promise<unknown>> = publicReadsInFlight,
): void {
  const marker = `/v1/public/${encodeURIComponent(schoolId)}/`;
  for (const key of inFlight.keys()) {
    if (key.includes(marker)) inFlight.delete(key);
  }
}
