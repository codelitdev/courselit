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
