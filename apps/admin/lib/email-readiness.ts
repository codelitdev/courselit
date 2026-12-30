import {
  EMAIL_READINESS_MESSAGES,
  emailReadinessProblem,
} from "@courselit/api-contract/email-readiness";

/** The message to show beside a disabled send button, or null when ready. */
export function emailReadinessMessage(email: {
  subject?: unknown;
  content?: unknown;
}): string | null {
  const problem = emailReadinessProblem(email);
  return problem ? EMAIL_READINESS_MESSAGES[problem] : null;
}

/**
 * The message for a sequence that can't be activated yet. In a sequence only
 * published emails are sent, so drafts may still be placeholders.
 */
export function sequenceReadinessMessage(
  emails: ReadonlyArray<{ subject?: unknown; content?: unknown; published?: boolean }>,
): string | null {
  for (let index = 0; index < emails.length; index += 1) {
    const email = emails[index]!;
    if (!email.published) continue;
    const message = emailReadinessMessage(email);
    if (message) return `Email ${index + 1}: ${message}`;
  }
  return null;
}

/** True when the school's mail settings hold no postal address. */
export function isMailingAddressMissing(
  settings: { postalAddress?: unknown } | null | undefined,
): boolean {
  return !settings?.postalAddress;
}
