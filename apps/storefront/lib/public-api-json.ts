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

/** How many times each school's cache was cleared in this process. */
export const schoolCacheGenerations: Map<string, number> = ((
  globalThis as { __courselitSchoolCacheGenerations?: Map<string, number> }
).__courselitSchoolCacheGenerations ??= new Map());

/**
 * Drops the school's in-flight reads from {@link shareInFlight}, so callers
 * after a change start a fresh read instead of joining one that began before
 * it, and counts the change for {@link readUnchangedBySave}. The reads
 * themselves finish for whoever already waits on them.
 */
export function forgetSchoolReadsInFlight(
  schoolId: string,
  inFlight: Map<string, Promise<unknown>> = publicReadsInFlight,
  generations: Map<string, number> = schoolCacheGenerations,
): void {
  generations.set(schoolId, (generations.get(schoolId) ?? 0) + 1);
  const marker = `/v1/public/${encodeURIComponent(schoolId)}/`;
  for (const key of inFlight.keys()) {
    if (key.includes(marker)) inFlight.delete(key);
  }
}

/**
 * Runs `read` for a cache fill, again if the school's cache was cleared while
 * it ran. Next stamps an entry with the time it is written, not the time its
 * read began, so a read that started before a save and finished after it
 * would put the old data back as fresh. After `attempts` tries the last
 * answer is used anyway: that takes several saves inside one API round trip.
 */
export async function readUnchangedBySave<T>(
  schoolId: string,
  read: () => Promise<T>,
  generations: Map<string, number> = schoolCacheGenerations,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const before = generations.get(schoolId) ?? 0;
    const value = await read();
    if ((generations.get(schoolId) ?? 0) === before || attempt >= attempts) {
      return value;
    }
  }
}
