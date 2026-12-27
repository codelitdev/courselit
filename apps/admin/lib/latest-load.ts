/**
 * Tells a list's current load from the ones it replaced. Filters stay usable
 * while a list loads, so a slow response for a filter the user already left
 * must not land in the list of the new one.
 */
export function createLatestLoad() {
  let latest = 0;
  const isLatest = (load: number) => () => load === latest;
  return {
    /** Starts a new list, replacing any load still running. */
    start: () => isLatest(++latest),
    /** Adds to the current list (load more): stale once a new list starts. */
    join: () => isLatest(latest),
  };
}
