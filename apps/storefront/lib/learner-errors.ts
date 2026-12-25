import { useCallback } from "react";
import { useTranslations } from "use-intl";
import { RequestError, requestErrorFrom } from "./request-json";

/** Translator over the `errors` namespace: `useTranslations("errors")`. */
type ErrorsTranslate = {
  (key: "generic" | "network"): string;
  has(key: string): boolean;
  // biome-ignore lint/suspicious/noExplicitAny: keys are checked with `has` first.
  (key: any): string;
};

/**
 * What to tell a learner when something fails, in the school's language.
 *
 * - An API error (`RequestError`) shows the message for its `reason`, else for
 *   its `code`, else `fallback` (what the screen was doing), else the generic
 *   message. The API's own English message is never shown, so internal
 *   details can't reach learners.
 * - A `TypeError` is the browser failing to reach the server ("Failed to
 *   fetch", "Load failed"); its text is the browser's, in English, so the
 *   learner gets the translated network message instead.
 * - Any other `Error` is one the storefront threw itself with a translated
 *   message, which is shown as is.
 * - Anything else gets `fallback`, else the generic message.
 */
export function learnerErrorMessage(
  t: ErrorsTranslate,
  error: unknown,
  fallback?: string,
): string {
  if (error instanceof RequestError) {
    if (error.reason && t.has(`reasons.${error.reason}`)) return t(`reasons.${error.reason}`);
    if (error.code && t.has(`codes.${error.code}`)) return t(`codes.${error.code}`);
    return fallback ?? t("generic");
  }
  if (error instanceof TypeError) return t("network");
  if (error instanceof Error && error.message) return error.message;
  return fallback ?? t("generic");
}

/**
 * The error for a checkout the API refused. A read-only school keeps its own
 * reason, so the learner reads why (#1286); anything else is `message`.
 */
export function checkoutRefusal(status: number, body: unknown, message: string): Error {
  const error = requestErrorFrom(status, body);
  return error.reason === "school_read_only" ? error : new Error(message);
}

/** `learnerErrorMessage` bound to the school's language, for client components. */
export function useLearnerErrorMessage(): (error: unknown, fallback?: string) => string {
  const t = useTranslations("errors");
  return useCallback(
    (error: unknown, fallback?: string) => learnerErrorMessage(t, error, fallback),
    [t],
  );
}
