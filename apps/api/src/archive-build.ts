import { zip } from "fflate";

/** Archives built at once per process; more wait their turn. */
const MAX_CONCURRENT_ARCHIVES = 3;

/** Runs at most `limit` tasks at once; the rest wait, first come first served. */
export function createTaskLimiter(limit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (running >= limit) {
      // The finishing task hands its place over, so `running` stays as it is.
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** Runs tasks with the same key one after another. */
export function createKeyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return async function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    tails.set(key, current);
    try {
      return await current;
    } finally {
      if (tails.get(key) === current) tails.delete(key);
    }
  };
}

/** Shared by everything that builds a file archive in memory for a learner. */
export const withArchiveSlot = createTaskLimiter(MAX_CONCURRENT_ARCHIVES);

const ENCODE_BATCH_CHARS = 256 * 1024;

/**
 * Joins text parts into one file's bytes a batch at a time, letting other
 * requests run between batches, so a long list doesn't hold them up.
 */
export async function encodeText(parts: Iterable<string>): Promise<Uint8Array> {
  const batches: Buffer[] = [];
  let batch: string[] = [];
  let chars = 0;
  for (const part of parts) {
    batch.push(part);
    chars += part.length;
    if (chars < ENCODE_BATCH_CHARS) continue;
    batches.push(Buffer.from(batch.join(""), "utf8"));
    batch = [];
    chars = 0;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  batches.push(Buffer.from(batch.join(""), "utf8"));
  return Buffer.concat(batches);
}

/** Zips files off the main thread, so other requests are served meanwhile. */
export function zipFiles(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, { level: 6 }, (error, bytes) =>
      error ? reject(error) : resolve(bytes),
    );
  });
}
