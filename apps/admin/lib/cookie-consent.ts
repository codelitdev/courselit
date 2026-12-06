import type {
  CodeSnippet,
  ContactCookieConsent,
  CookieCategory,
  CookieConsentSettings,
  OptionalCookieCategory,
  UpdateCookieConsentSettingsBody,
} from "@courselit/api-contract";
import { getLearnerMessages } from "@courselit/learner-i18n";
import {
  categoriesInUse,
  servicesByCategory,
} from "@frontlit/page-builder/consent/core";

export const CATEGORY_LABELS: Record<CookieCategory, string> = {
  necessary: "Necessary",
  preferences: "Preferences",
  analytics: "Analytics",
  marketing: "Marketing",
};

const OPTIONAL: OptionalCookieCategory[] = ["preferences", "analytics", "marketing"];

export type DefaultBannerText = {
  title: string;
  description: string;
  categories: Record<OptionalCookieCategory, string>;
};

/** The text the banner shows when a field is left empty, in the site's
 * language (any value; unknown ones mean English), from the same messages
 * the storefront uses. The form shows it as placeholders. */
export function defaultBannerText(locale: unknown): DefaultBannerText {
  const { pageBuilder } = getLearnerMessages(locale).editor;
  return {
    title: pageBuilder.cookieBannerTitle,
    description: pageBuilder.cookieBannerDescription,
    categories: {
      preferences: pageBuilder.categoryPreferencesDescription,
      analytics: pageBuilder.categoryAnalyticsDescription,
      marketing: pageBuilder.categoryMarketingDescription,
    },
  };
}

/**
 * The categories the banner lists for these snippets: the same rules the API
 * and the storefront use, from the shared consent package.
 */
export function bannerCategories(
  snippets: ReadonlyArray<Pick<CodeSnippet, "code" | "category">>,
): OptionalCookieCategory[] {
  return categoriesInUse(snippets);
}

/** The services the banner lists under each category, from the snippet names. */
export function bannerServices(
  snippets: ReadonlyArray<Pick<CodeSnippet, "name" | "code" | "category">>,
): Partial<Record<OptionalCookieCategory, string>> {
  return servicesByCategory(snippets);
}

/** The banner form's editable values. Empty text means the default. */
export type CookieBannerDraft = {
  enabled: boolean;
  title: string;
  description: string;
  policyUrl: string;
  categories: Record<OptionalCookieCategory, { description: string }>;
};

export function draftFromSettings(settings: CookieConsentSettings): CookieBannerDraft {
  const text = (id: OptionalCookieCategory) => ({
    description: settings.categories[id].description ?? "",
  });
  return {
    enabled: settings.enabled,
    title: settings.title ?? "",
    description: settings.description ?? "",
    policyUrl: settings.policyUrl ?? "",
    categories: {
      preferences: text("preferences"),
      analytics: text("analytics"),
      marketing: text("marketing"),
    },
  };
}

const orNull = (value: string) => (value.trim() ? value.trim() : null);

/** Only what changed between the saved banner and the form; null when nothing did. */
export function cookieBannerPatch(
  saved: CookieBannerDraft,
  draft: CookieBannerDraft,
): UpdateCookieConsentSettingsBody | null {
  const patch: UpdateCookieConsentSettingsBody = {};
  if (saved.enabled !== draft.enabled) patch.enabled = draft.enabled;
  for (const key of ["title", "description", "policyUrl"] as const) {
    if (orNull(saved[key]) !== orNull(draft[key])) patch[key] = orNull(draft[key]);
  }
  for (const id of OPTIONAL) {
    const description = orNull(draft.categories[id].description);
    if (orNull(saved.categories[id].description) === description) continue;
    patch.categories ??= {};
    patch.categories[id] = { description };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/** A path on the site (`/privacy`) or an http(s) link, as the API accepts. */
export function isValidPolicyUrl(value: string): boolean {
  const url = value.trim();
  if (!url) return true;
  return /^\/(?!\/)/.test(url) || /^https?:\/\/[^\s]+$/i.test(url);
}

export const CONSENT_ACTION_LABELS: Record<ContactCookieConsent["action"], string> = {
  accept_all: "Accepted all",
  reject_all: "Rejected all",
  custom: "Chose categories",
};

/** "Analytics, Marketing" for what was accepted beyond necessary, or "Necessary only". */
export function acceptedCategoriesLabel(categories: readonly CookieCategory[]): string {
  const optional = categories.filter((category) => category !== "necessary");
  return optional.length > 0
    ? optional.map((category) => CATEGORY_LABELS[category]).join(", ")
    : "Necessary only";
}
