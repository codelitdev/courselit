import { createLearnerTranslator } from "./translator.ts";

/**
 * Names CourseLit gives the content it creates for a school (the first
 * section, the first lesson, a free plan). They are stored as editable school
 * content, so they are written once, in the school's language.
 */
export type DefaultContentName = "freePlan" | "gettingStarted" | "firstLesson" | "firstSection";

export function defaultContentName(locale: unknown, name: DefaultContentName): string {
  return createLearnerTranslator(locale).t(`layout.siteDefaults.${name}`);
}
