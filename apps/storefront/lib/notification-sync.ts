/**
 * How the learner notifications bell keeps in sync (the admin bell does the
 * same, in apps/admin/lib/notification-sync.ts): a live EventSource, and
 * when that fails, reconnect attempts spaced by exponential backoff with
 * jitter, each preceded by one catch-up fetch. Overlapping fetches share one
 * request, and a hidden tab neither streams nor polls.
 */

export type BackoffOptions = {
  baseMs?: number;
  maxMs?: number;
  /** Returns a number in [0, 1); injectable for tests. */
  random?: () => number;
};

export const NOTIFICATION_BACKOFF_BASE_MS = 2_000;
export const NOTIFICATION_BACKOFF_MAX_MS = 60_000;
/** Focus and tab switches refresh at most this often. */
export const NOTIFICATION_REFRESH_MIN_INTERVAL_MS = 15_000;

/**
 * Delay before retry number `attempt` (1-based): the exponential step
 * `base * 2^(attempt - 1)`, capped at `max`, with "equal jitter" so it lands
 * between half and all of that step. Many tabs failing together spread out
 * instead of reconnecting in lockstep.
 */
export function backoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const base = options.baseMs ?? NOTIFICATION_BACKOFF_BASE_MS;
  const max = options.maxMs ?? NOTIFICATION_BACKOFF_MAX_MS;
  const random = options.random ?? Math.random;
  const step = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  return Math.round(step / 2 + random() * (step / 2));
}

/** Wraps `fn` so calls made while one is running share that run. */
export function createSingleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    if (inFlight) return inFlight;
    inFlight = fn().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

/** Whether a focus or tab-visible event should refresh the list. */
export function shouldRefreshOnFocus(input: {
  visible: boolean;
  lastLoadedAt: number;
  now: number;
  minIntervalMs?: number;
}): boolean {
  if (!input.visible) return false;
  return (
    input.now - input.lastLoadedAt >=
    (input.minIntervalMs ?? NOTIFICATION_REFRESH_MIN_INTERVAL_MS)
  );
}
