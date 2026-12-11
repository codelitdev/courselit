/** Fired on `window` after the learner posts, comments, reacts or votes, so
 * Home's points, streak, challenges and getting-started checklist can reload
 * without a full page refresh. */
export const LEARNER_COMMUNITY_ACTIVITY = "courselit:learner-community-activity";

export function announceCommunityActivity(target: EventTarget | undefined = globalThis.window) {
  target?.dispatchEvent(new Event(LEARNER_COMMUNITY_ACTIVITY));
}

/** Calls `onActivity` on each announcement; returns the unsubscribe function. */
export function onCommunityActivity(
  onActivity: () => void,
  target: EventTarget | undefined = globalThis.window,
) {
  if (!target) return () => undefined;
  target.addEventListener(LEARNER_COMMUNITY_ACTIVITY, onActivity);
  return () => target.removeEventListener(LEARNER_COMMUNITY_ACTIVITY, onActivity);
}

/**
 * Wraps `fetcher` so a burst of calls (several reactions in a row, or two
 * widgets hearing the same announcement) makes one request: each call waits
 * until `waitMs` pass without another, then every caller gets that one
 * request's result.
 */
export function coalesceRequests<T>(
  fetcher: () => Promise<T>,
  waitMs: number,
  timers: {
    set: (callback: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  } = {
    set: (callback, ms) => setTimeout(callback, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): () => Promise<T> {
  let timer: unknown = null;
  let waiting: Array<{ resolve: (value: T) => void; reject: (error: unknown) => void }> = [];
  return () =>
    new Promise<T>((resolve, reject) => {
      waiting.push({ resolve, reject });
      if (timer !== null) timers.clear(timer);
      timer = timers.set(() => {
        timer = null;
        const callers = waiting;
        waiting = [];
        fetcher().then(
          (value) => {
            for (const caller of callers) caller.resolve(value);
          },
          (error) => {
            for (const caller of callers) caller.reject(error);
          },
        );
      }, waitMs);
    });
}
