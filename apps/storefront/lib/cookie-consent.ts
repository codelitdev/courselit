import type {
  OptionalCookieCategory,
  PublicCookieConsent,
  RecordCookieConsentBody,
} from "@courselit/api-contract";
import type { WidgetInstance } from "@frontlit/page-builder/models";

/**
 * Storefront glue for the shared consent package
 * (`@frontlit/page-builder/consent`): the cookie name, what a decision is
 * logged as, and the footer's "Cookie settings" link.
 */

/** The consent cookie. Host-only (`__Host-`) over HTTPS, like the session cookie. */
export const CONSENT_COOKIE = "courselit.consent";

export function consentCookieName(secure: boolean): string {
  return secure ? `__Host-${CONSENT_COOKIE}` : CONSENT_COOKIE;
}

/** Whether the banner is on and the school's code needs consent. */
export function cookieConsentActive(
  consent: PublicCookieConsent | null | undefined,
): consent is PublicCookieConsent {
  return Boolean(consent?.enabled && consent.categories.length > 0);
}

/**
 * The categories the banner lists, for the consent package: the ones the
 * school's code snippets use, each with the school's description and the
 * services derived from the snippet names (both left to the package's
 * defaults when unset).
 */
export function consentConfigCategories(
  consent: PublicCookieConsent,
): Array<{ id: OptionalCookieCategory; description?: string; services?: string }> {
  return consent.categories.map((category) => ({
    id: category.id,
    description: category.description ?? undefined,
    services: category.services ?? undefined,
  }));
}

/** How the consent log names a decision, given the categories it accepted. */
export function decisionAction(
  accepted: readonly string[],
  inUse: readonly OptionalCookieCategory[],
): RecordCookieConsentBody["action"] {
  const optional = inUse.filter((id) => accepted.includes(id));
  if (optional.length === 0) return "reject_all";
  if (optional.length === inUse.length) return "accept_all";
  return "custom";
}

/** The link that opens the cookie preferences (handled by the consent package). */
export const COOKIE_SETTINGS_HREF = "#cookie-settings";
const COOKIE_SETTINGS_LINK_ID = "courselit-footer-cookie-settings";
const LEGAL_COLUMN_ID = "courselit-footer-legal";

type FooterLink = { id: string; label: string; href: string };
type FooterColumn = { id: string; title: string; links: FooterLink[] };

/**
 * The layout with a "Cookie settings" link in the footer, so visitors can
 * change their choice from every page. It joins the Legal column (the one
 * with the privacy policy link), else the last column, else a new Legal
 * column. A footer that already links to `#cookie-settings` is left alone.
 */
export function withCookieSettingsLink(
  layout: WidgetInstance[],
  labels: { cookieSettings: string; legal: string },
): WidgetInstance[] {
  return layout.map((instance) => {
    if (instance.name !== "footer") return instance;
    const settings = (instance.settings ?? {}) as { columns?: FooterColumn[] };
    const columns = Array.isArray(settings.columns) ? settings.columns : [];
    if (
      columns.some((column) =>
        column.links?.some((l) => l.href === COOKIE_SETTINGS_HREF),
      )
    ) {
      return instance;
    }
    const link: FooterLink = {
      id: COOKIE_SETTINGS_LINK_ID,
      label: labels.cookieSettings,
      href: COOKIE_SETTINGS_HREF,
    };
    let index = columns.findIndex(
      (column) =>
        column.id === LEGAL_COLUMN_ID ||
        column.links?.some((l) => l.href === "/privacy"),
    );
    if (index < 0) index = columns.length - 1;
    const nextColumns =
      index < 0
        ? [{ id: LEGAL_COLUMN_ID, title: labels.legal, links: [link] }]
        : columns.map((column, i) =>
            i === index
              ? { ...column, links: [...(column.links ?? []), link] }
              : column,
          );
    return { ...instance, settings: { ...settings, columns: nextColumns } };
  });
}
