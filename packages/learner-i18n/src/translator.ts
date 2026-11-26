import { createFormatter, createTranslator } from "use-intl/core";
import { resolveLearnerLocale } from "./locales.js";
import { getLearnerMessages } from "./messages.js";

/**
 * A translator and formatter for code outside React (API emails and
 * notifications), on the same messages as the storefront.
 *
 * `timeZone` defaults to UTC, which is what the API's servers already use.
 */
export function createLearnerTranslator(
  value: unknown,
  options: { timeZone?: string } = {},
) {
  const locale = resolveLearnerLocale(value);
  const messages = getLearnerMessages(locale);
  const timeZone = options.timeZone ?? "UTC";
  return {
    locale,
    t: createTranslator({ locale, messages, timeZone }),
    format: createFormatter({ locale, timeZone }),
  };
}

export type LearnerTranslator = ReturnType<typeof createLearnerTranslator>;
