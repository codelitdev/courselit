import type { MarketingPreference } from "@courselit/api-contract";
import { retryAfterSeconds, tooManyAttemptsMessage } from "@/lib/rate-limit";

const PATH = "/api/v1/marketing-preference";

export const MARKETING_BLOCKED_MESSAGE =
  "We can't send news to this email address, because an earlier email was reported as spam.";
export const MARKETING_SAVE_ERROR = "Your choice wasn't saved. Try again.";

/** Null when it can't be read; nothing is asked or shown then. */
export async function fetchMarketingPreference(): Promise<MarketingPreference | null> {
  try {
    const response = await fetch(PATH, { credentials: "include", cache: "no-store" });
    return response.ok ? ((await response.json()) as MarketingPreference) : null;
  } catch {
    return null;
  }
}

/**
 * Saves the answer, or throws an error with a message to show. A yes can come
 * back as not subscribed: the address is blocked (`MARKETING_BLOCKED_MESSAGE`).
 */
export async function saveMarketingPreference(
  subscribed: boolean,
): Promise<MarketingPreference> {
  const response = await fetch(PATH, {
    method: "PUT",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ subscribed }),
  }).catch(() => null);
  if (!response?.ok) {
    const body = await response?.json().catch(() => null);
    throw new Error(
      response?.status === 429
        ? tooManyAttemptsMessage(retryAfterSeconds(response, body))
        : MARKETING_SAVE_ERROR,
    );
  }
  return (await response.json()) as MarketingPreference;
}
