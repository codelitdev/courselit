import type { useTranslations } from "use-intl";

/** `useTranslations("editor")`: upload messages live under `editor.uploads`. */
export type UploadMessagesTranslator = ReturnType<typeof useTranslations<"editor">>;

/**
 * What learners see when an upload is refused for storage reasons. It never
 * names the school's plan or usage (docs/wip/plan-limits.md, S2).
 */
export const LEARNER_UPLOAD_REFUSALS = {
  upload_not_allowed: "uploads.notAllowed",
  unsupported_community_media_type: "uploads.unsupportedCommunityMediaType",
} as const;

/** The message for a refused upload, by reason or HTTP status. */
export function learnerUploadErrorMessage(
  status: number,
  reason: string,
  fallback: string,
  t: UploadMessagesTranslator,
): string {
  if (Object.hasOwn(LEARNER_UPLOAD_REFUSALS, reason)) {
    return t(LEARNER_UPLOAD_REFUSALS[reason as keyof typeof LEARNER_UPLOAD_REFUSALS]);
  }
  if (status === 429) return t("uploads.tooManyUploads");
  if (status === 403) return t("uploads.forbidden");
  return fallback;
}
