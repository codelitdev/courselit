import { isIP } from "node:net";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import type { SendLitConsentInput } from "./sendlit-client.js";

/**
 * How a person's marketing email choice was made, kept by the mailing
 * service as their consent history (GDPR Art. 7(1)). Every subscription
 * change CourseLit makes carries one.
 */
export type MarketingConsent = SendLitConsentInput;

/** Where in CourseLit a marketing choice was made. Stored as the consent
 * record's `source`. */
export const MarketingConsentSource = {
  /** The newsletter block on the school's website. */
  NEWSLETTER_SIGNUP: "newsletter_signup",
  /** A free lead-magnet product claimed with an email address. */
  LEAD_MAGNET: "lead_magnet",
  /** The marketing box at checkout or on the free enroll button, shown
   * unticked by the school's choice and ticked by the learner: an explicit
   * opt-in. */
  CHECKOUT: "checkout",
  /** The "email me about other courses" box at checkout or when enrolling
   * in a free product, shown ticked (the school's default) and kept ticked
   * by the learner, who could untick it. So
   * the basis is the existing-customer exemption (ePrivacy Art. 13(2)):
   * the address came from a purchase or signup, and every marketing email
   * carries an unsubscribe link. */
  CHECKOUT_CUSTOMER: "checkout_customer",
  /** The learner's own email updates switch on their profile. */
  LEARNER_PROFILE: "learner_profile",
  /** An admin adding a contact. */
  ADMIN_CREATED: "admin_contact_created",
  /** An admin importing contacts from a file. */
  ADMIN_IMPORT: "admin_contact_import",
  /** An admin changing a contact's subscription. */
  ADMIN_EDIT: "admin_contact_edit",
  /** The choice the person had made on CourseLit v0, carried over when the
   * school moved to this version. */
  V0_MIGRATION: "courselit_v0_migration",
} as const;

const MAX_WORDING_LENGTH = 2_000;
const MAX_USER_AGENT_LENGTH = 512;

type Headers = Record<string, string | string[] | undefined>;

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() || undefined;
}

/** The wording the person saw, trimmed and cut to what the mailing service
 * keeps. Blank wording is left out rather than stored empty. */
export function consentWording(
  ...parts: (string | null | undefined)[]
): string | undefined {
  const text = parts
    .map((part) => part?.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
  return text ? text.slice(0, MAX_WORDING_LENGTH) : undefined;
}

/**
 * Consent the person gave themself in this request: the source, the wording
 * they saw, and their address and browser as the HTTP edge resolved them.
 */
export function personConsent(
  source: string,
  headers: Headers,
  wording?: string | null,
): MarketingConsent {
  const ipAddress = header(headers, CLIENT_IP_HEADER);
  const userAgent = header(headers, "user-agent");
  const text = consentWording(wording);
  return {
    source,
    actor: "contact",
    ...(text ? { wording: text } : {}),
    ...(ipAddress && isIP(ipAddress) ? { ipAddress } : {}),
    ...(userAgent ? { userAgent: userAgent.slice(0, MAX_USER_AGENT_LENGTH) } : {}),
  };
}

/** A change an admin made on someone's behalf, attributed to the admin. */
export function adminConsent(source: string, adminId: string): MarketingConsent {
  return { source, actor: "app", externalActorId: adminId };
}
