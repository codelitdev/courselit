/**
 * Runs `run` on a timer until stopped. A run is skipped while the one before it
 * is still going. Stopping waits for the run in hand.
 */
export function startBackgroundTask(options: {
  intervalMs: number;
  /** When the first run starts; one interval after the start when unset. */
  firstRunMs?: number;
  run: () => Promise<unknown>;
  onError: (error: unknown) => void;
}): () => Promise<void> {
  let running: Promise<void> | null = null;
  const start = () => {
    running ??= Promise.resolve()
      .then(options.run)
      .then(() => undefined, options.onError)
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(start, options.intervalMs);
  const first =
    options.firstRunMs === undefined
      ? undefined
      : setTimeout(start, options.firstRunMs);
  return async () => {
    clearInterval(timer);
    clearTimeout(first);
    await running;
  };
}

/** Waits until everything has stopped, but no longer than `timeoutMs`. Returns
 * whether it all did. */
export async function stopWithin(
  stopping: readonly Promise<unknown>[],
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const stopped = Promise.allSettled(stopping).then(() => true);
  return Promise.race([stopped, timeout]).finally(() => clearTimeout(timer));
}
