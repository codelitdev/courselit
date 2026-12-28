import { errorReason } from "./sso";

/** For a request that got no answer at all. */
export const NETWORK_ERROR_MESSAGE =
  "Couldn't reach the server. Check your connection and try again.";

/**
 * Why the API refused a request: the message for its `reason` when `reasons`
 * has one, else its own message. A server failure gets `fallback`, since its
 * text says nothing useful.
 */
export async function responseMessage(
  response: Response,
  fallback: string,
  reasons: Readonly<Record<string, string>> = {},
): Promise<string> {
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const reason = errorReason(body);
  if (reason && Object.hasOwn(reasons, reason)) return reasons[reason]!;
  if (response.status < 500 && typeof body?.message === "string" && body.message) {
    return body.message;
  }
  return fallback;
}
