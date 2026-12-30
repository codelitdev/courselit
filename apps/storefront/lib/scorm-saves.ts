import { SCORM_MAX_UPDATES } from "@courselit/api-contract/scorm";
import { backoffDelay } from "./notification-sync";

type Updates = Record<string, string>;

/** Under the API's 128 KB request limit. */
export const SCORM_REQUEST_MAX_BYTES = 120 * 1024;
/** Tries in a row before waiting for the package to save again. */
const MAX_ATTEMPTS = 8;

const encoder = new TextEncoder();

/** The first of `pending` that fit in one request; always at least one. */
function nextBatch(pending: Iterable<[string, string]>, maxCount: number): Updates {
  const batch: Updates = {};
  let count = 0;
  let bytes = encoder.encode('{"updates":{}}').length;
  for (const [key, value] of pending) {
    bytes += encoder.encode(`${JSON.stringify(key)}:${JSON.stringify(value)},`).length;
    if (count > 0 && (count === maxCount || bytes > SCORM_REQUEST_MAX_BYTES)) break;
    batch[key] = value;
    count += 1;
  }
  return batch;
}

/** Whether the server will never take these values, however often they're sent. */
function isRejected(status: number): boolean {
  return status === 400 || status === 413 || status === 422;
}

/**
 * Saves what a SCORM package sets, in order and one request at a time. A value
 * stays in `pending` until the server has it, so a failed request loses
 * nothing and a newer value simply takes the older one's place.
 */
export function createScormSaves({
  send,
  setTimer = (run, ms) => setTimeout(run, ms),
}: {
  /** Sends one request and resolves with its status. */
  send: (updates: Updates) => Promise<number>;
  /** Injectable for tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
}) {
  const pending = new Map<string, string>();
  let sending = false;
  let failures = 0;
  let retryWaiting = false;
  let maxCount = SCORM_MAX_UPDATES;

  function remove(batch: Updates) {
    for (const [key, value] of Object.entries(batch)) {
      if (pending.get(key) === value) pending.delete(key);
    }
  }

  function retryLater() {
    failures += 1;
    if (failures >= MAX_ATTEMPTS) {
      failures = 0;
    } else if (!retryWaiting) {
      retryWaiting = true;
      setTimer(() => {
        retryWaiting = false;
        void run();
      }, backoffDelay(failures));
    }
  }

  async function run() {
    if (sending) return;
    sending = true;
    try {
      while (pending.size > 0) {
        const batch = nextBatch(pending, maxCount);
        const status = await send(batch).catch(() => 0);
        const count = Object.keys(batch).length;
        if (status >= 200 && status < 300) {
          remove(batch);
          failures = 0;
        } else if (isRejected(status)) {
          // One bad value refuses the whole request, so narrow it down and
          // drop only that one.
          if (count > 1) {
            maxCount = Math.ceil(count / 2);
            continue;
          }
          remove(batch);
          maxCount = SCORM_MAX_UPDATES;
        } else {
          retryLater();
          return;
        }
      }
      maxCount = SCORM_MAX_UPDATES;
    } finally {
      sending = false;
    }
  }

  return {
    pending,
    flush: () => void run(),
    /** Everything the server hasn't confirmed, as request-sized batches. */
    unsaved(): Updates[] {
      const left = [...pending];
      const batches: Updates[] = [];
      while (left.length > 0) {
        const batch = nextBatch(left, SCORM_MAX_UPDATES);
        batches.push(batch);
        left.splice(0, Object.keys(batch).length);
      }
      return batches;
    },
  };
}
