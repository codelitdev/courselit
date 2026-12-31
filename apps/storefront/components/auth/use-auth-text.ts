"use client";

import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { AuthText } from "@/lib/login-methods";

/** Sign-in messages in the school's language, for the React-free sign-in helpers. */
export function useAuthText(): AuthText {
  const t = useTranslations("auth");
  const tErrors = useTranslations("errors");
  return useMemo(
    () => ({
      signInWithProvider: (name: string) => t("signInWithProvider", { name }),
      signInWithSso: t("signInWithSso"),
      googleFailed: t("googleFailed"),
      ssoFailed: t("ssoFailed"),
      ssoRequired: t("ssoRequired"),
      ssoUnavailable: t("ssoUnavailable"),
      emailSignInDisabled: t("emailSignInDisabled"),
      rateLimited: t("rateLimited"),
      rateLimitedSeconds: (seconds: number) => t("rateLimitedSeconds", { seconds }),
      rateLimitedMinutes: (minutes: number) => t("rateLimitedMinutes", { minutes }),
      captchaFailed: t("captchaFailed"),
      sendCodeFailed: t("sendCodeFailed"),
      invalidCode: t("invalidCode"),
      accountDeactivated: t("accountDeactivated"),
      signInMethodDisabled: tErrors("reasons.sign_in_method_disabled"),
      saveNameFailed: t("nameStep.saveFailed"),
    }),
    [t, tErrors],
  );
}
