/**
 * The languages a school can run its learner experience in. One language per
 * school (docs/learner-i18n-prd.md). This file has no dependencies, so the API
 * contract and the admin app can import the list without the catalogues.
 */
export const LEARNER_LOCALES = ["en", "es", "fr", "de", "pt-BR", "it"] as const;

export type LearnerLocale = (typeof LEARNER_LOCALES)[number];

export const DEFAULT_LEARNER_LOCALE: LearnerLocale = "en";

/** Each language's name in that language, for pickers. */
export const LEARNER_LOCALE_LABELS: Record<LearnerLocale, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  "pt-BR": "Português (Brasil)",
  it: "Italiano",
};

export function isLearnerLocale(value: unknown): value is LearnerLocale {
  return (
    typeof value === "string" && (LEARNER_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Turns any stored or incoming value into a supported locale. Use it wherever a
 * locale is read: `schools.locale` is free text, and imported schools can hold
 * values such as `en-US`, `pt` or `hi`.
 *
 * Exact match (case-insensitive, `_` or `-`), then the same language in another
 * region (`pt-PT` → `pt-BR`, `es-MX` → `es`), else English.
 */
export function resolveLearnerLocale(value: unknown): LearnerLocale {
  if (typeof value !== "string") return DEFAULT_LEARNER_LOCALE;
  const tag = value.trim().replace(/_/g, "-").toLowerCase();
  if (!tag) return DEFAULT_LEARNER_LOCALE;
  const exact = LEARNER_LOCALES.find((locale) => locale.toLowerCase() === tag);
  if (exact) return exact;
  const language = tag.split("-")[0];
  return (
    LEARNER_LOCALES.find((locale) => locale.toLowerCase().split("-")[0] === language) ??
    DEFAULT_LEARNER_LOCALE
  );
}

/** Open Graph `og:locale` for each language (`language_TERRITORY`). */
const OG_LOCALES: Record<LearnerLocale, string> = {
  en: "en_US",
  es: "es_LA",
  fr: "fr_FR",
  de: "de_DE",
  "pt-BR": "pt_BR",
  it: "it_IT",
};

/** The `og:locale` for any stored value (see `resolveLearnerLocale`). */
export function ogLocaleFor(value: unknown): string {
  return OG_LOCALES[resolveLearnerLocale(value)];
}
