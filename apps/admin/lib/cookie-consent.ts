import type {
  ContactCookieConsent,
  CookieCategory,
  CookieConsentSettings,
  OptionalCookieCategory,
  UpdateCookieConsentSettingsBody,
} from "@courselit/api-contract";
import { defaultPageBuilderLabels } from "@frontlit/page-builder/components";
import { categoriesInUse } from "@frontlit/page-builder/consent/core";

/** The category choices for a code injection field, as Wix offers them. */
export const CODE_CATEGORY_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  description: string;
  categories: CookieCategory[];
}> = [
  {
    value: "analytics_and_marketing",
    label: "Analytics and marketing",
    description: "Runs only after a visitor accepts both analytics and marketing.",
    categories: ["analytics", "marketing"],
  },
  {
    value: "analytics",
    label: "Analytics",
    description: "Runs after a visitor accepts analytics cookies.",
    categories: ["analytics"],
  },
  {
    value: "marketing",
    label: "Marketing",
    description: "Runs after a visitor accepts marketing cookies.",
    categories: ["marketing"],
  },
  {
    value: "preferences",
    label: "Preferences",
    description: "Runs after a visitor accepts preference cookies.",
    categories: ["preferences"],
  },
  {
    value: "necessary",
    label: "Necessary",
    description:
      "Runs at once, without asking. Only for code your site can't work without.",
    categories: ["necessary"],
  },
];

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/** The select value for a field's categories; null for a combination the
 * select doesn't offer (one saved through the API). */
export function codeCategoryOption(
  categories: readonly CookieCategory[],
): string | null {
  return (
    CODE_CATEGORY_OPTIONS.find((option) => sameSet(option.categories, categories))
      ?.value ?? null
  );
}

export function categoriesForOption(value: string): CookieCategory[] | null {
  const option = CODE_CATEGORY_OPTIONS.find((item) => item.value === value);
  return option ? [...option.categories] : null;
}

export function sameCategories(
  a: readonly CookieCategory[],
  b: readonly CookieCategory[],
): boolean {
  return sameSet(a, b);
}

export const CATEGORY_LABELS: Record<CookieCategory, string> = {
  necessary: "Necessary",
  preferences: "Preferences",
  analytics: "Analytics",
  marketing: "Marketing",
};

const OPTIONAL: OptionalCookieCategory[] = ["preferences", "analytics", "marketing"];

/** English defaults the banner shows when a field is left empty, from the
 * shared consent package. They are placeholders here; the storefront shows
 * them in the site's language. */
export const DEFAULT_BANNER_TEXT = {
  title: defaultPageBuilderLabels.cookieBannerTitle,
  description: defaultPageBuilderLabels.cookieBannerDescription,
  categories: {
    preferences: defaultPageBuilderLabels.categoryPreferencesDescription,
    analytics: defaultPageBuilderLabels.categoryAnalyticsDescription,
    marketing: defaultPageBuilderLabels.categoryMarketingDescription,
  } satisfies Record<OptionalCookieCategory, string>,
};

/**
 * The categories the banner will list once the page is saved, from the code
 * as it is now typed: the same rules the API and the storefront use.
 */
export function bannerCategories(
  fields: ReadonlyArray<{ code: string; categories: readonly CookieCategory[] }>,
): OptionalCookieCategory[] {
  return categoriesInUse(
    fields.map((field) => ({ html: field.code, category: field.categories })),
  );
}

/** The banner form's editable values. Empty text means the default. */
export type CookieBannerDraft = {
  enabled: boolean;
  title: string;
  description: string;
  policyUrl: string;
  categories: Record<OptionalCookieCategory, { description: string; services: string }>;
};

export function draftFromSettings(settings: CookieConsentSettings): CookieBannerDraft {
  const text = (id: OptionalCookieCategory) => ({
    description: settings.categories[id].description ?? "",
    services: settings.categories[id].services ?? "",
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
    for (const key of ["description", "services"] as const) {
      if (orNull(saved.categories[id][key]) === orNull(draft.categories[id][key]))
        continue;
      patch.categories ??= {};
      patch.categories[id] = {
        ...patch.categories[id],
        [key]: orNull(draft.categories[id][key]),
      };
    }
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
