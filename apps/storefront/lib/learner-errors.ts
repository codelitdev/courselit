import { RequestError } from "./request-json";

/** Translator over the `errors` namespace: `useTranslations("errors")`. */
type ErrorsTranslate = {
  (key: "generic"): string;
  has(key: string): boolean;
  // biome-ignore lint/suspicious/noExplicitAny: keys are checked with `has` first.
  (key: any): string;
};

/**
 * What to tell a learner when something fails, in the school's language.
 *
 * - An API error (`RequestError`) shows the message for its `reason`, else for
 *   its `code`, else the generic one. The API's own English message is never
 *   shown, so internal details can't reach learners.
 * - Any other `Error` is one the storefront threw itself with a translated
 *   message, which is shown as is.
 * - Anything else gets the generic message.
 */
export function learnerErrorMessage(t: ErrorsTranslate, error: unknown): string {
  if (error instanceof RequestError) {
    if (error.reason && t.has(`reasons.${error.reason}`)) return t(`reasons.${error.reason}`);
    if (error.code && t.has(`codes.${error.code}`)) return t(`codes.${error.code}`);
    return t("generic");
  }
  if (error instanceof Error && error.message) return error.message;
  return t("generic");
}
