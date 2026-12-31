import { backoffDelay } from "./notification-sync";
import { RequestError } from "./request-json";

export type LearnerSessionOutcome<T> =
  | { status: "signed_in"; learner: T }
  | { status: "signed_out" }
  /** The server couldn't say, so the learner may well still be signed in. */
  | { status: "unavailable" };

const ATTEMPTS = 4;
const RETRY_BASE_MS = 1_000;

/** Whether a failed request is an answer ("no session") and not an outage. */
function isRefusal(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

/** Loads who is signed in, retrying a few times while the server can't answer. */
export async function loadLearnerSession<T>(
  request: () => Promise<T | null>,
  options: { wait?: (ms: number) => Promise<unknown> } = {},
): Promise<LearnerSessionOutcome<T>> {
  const wait =
    options.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      const learner = await request();
      if (learner) return { status: "signed_in", learner };
    } catch (error) {
      if (isRefusal(error)) return { status: "signed_out" };
    }
    if (attempt === ATTEMPTS) return { status: "unavailable" };
    await wait(backoffDelay(attempt, { baseMs: RETRY_BASE_MS }));
  }
}
