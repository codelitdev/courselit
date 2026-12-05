import type { RecordCookieConsentBody } from "@courselit/api-contract";
import { learnerHeaders } from "@/lib/school";

/**
 * Sends a visitor's cookie banner decision to the school's consent log. The
 * API adds the anonymized address and the browser, and attaches the learner
 * when they are signed in. Failures are swallowed: the decision is already in
 * the visitor's cookie, and the log must never block the site.
 */
export async function recordCookieConsentDecision(
  decision: RecordCookieConsentBody,
): Promise<boolean> {
  try {
    const response = await fetch("/api/v1/learner/site/cookie-consent", {
      method: "POST",
      credentials: "include",
      // Withdrawing consent reloads the page right after this call.
      keepalive: true,
      headers: learnerHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(decision),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * After sign-in: attaches the learner to the decisions they made anonymously
 * on this site, using the consent id from their own consent cookie.
 */
export async function linkCookieConsentDecisions(consentId: string): Promise<number> {
  try {
    const response = await fetch("/api/v1/learner/site/cookie-consent/link", {
      method: "POST",
      credentials: "include",
      headers: learnerHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ consentId }),
    });
    if (!response.ok) return 0;
    const body = (await response.json()) as { linked?: number };
    return body.linked ?? 0;
  } catch {
    return 0;
  }
}
