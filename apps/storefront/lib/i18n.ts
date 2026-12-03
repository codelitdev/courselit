import {
  createLearnerTranslator,
  type LearnerLocale,
  resolveLearnerLocale,
} from "@courselit/learner-i18n";
import { cache } from "react";
import { getSettings } from "./courselit-public";

/**
 * The school's learner-side language, from its cached public site settings
 * (no extra request). Never read from request headers or cookies, so pages
 * keep their caching. Unknown or unavailable settings mean English.
 */
export const getSchoolLocale = cache(async (schoolId: string): Promise<LearnerLocale> => {
  const settings = await getSettings(schoolId);
  return resolveLearnerLocale(settings?.locale);
});

/**
 * Translator and formatter for server components and route handlers:
 * `const { t } = await getStorefrontTranslator(schoolId); t("common.close")`.
 */
export async function getStorefrontTranslator(schoolId: string) {
  return createLearnerTranslator(await getSchoolLocale(schoolId));
}
