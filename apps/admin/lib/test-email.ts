import { formatWait } from "./rate-limit";

type ErrorBody = {
  message?: string;
  details?: {
    reason?: string;
    limit?: number;
    remaining?: number;
    retryAfterSeconds?: number;
  };
} | null;

/** Why a test email couldn't be sent, for the person who tried. */
export function testEmailError(status: number, body: ErrorBody): string {
  const details = body?.details;
  if (details?.reason === "test_email_limit") {
    const { limit, remaining, retryAfterSeconds } = details;
    const wait = retryAfterSeconds
      ? ` Try again in ${formatWait(retryAfterSeconds)}.`
      : "";
    return remaining
      ? `Your school can send ${limit} test emails a day, one per address, and has ${remaining} left. Send to fewer addresses.`
      : `Your school has sent its ${limit} test emails for the day.${wait}`;
  }
  if (details?.reason === "school_unavailable") {
    return "Your school needs a plan before it can send test emails.";
  }
  if (details?.reason?.endsWith("quota_exhausted")) {
    return "Your school has no marketing emails left on its plan, so it can't send a test.";
  }
  if (status === 429) return "You've sent too many tests for now. Try again later.";
  return details?.reason || body?.message || "Unable to send the test email.";
}
