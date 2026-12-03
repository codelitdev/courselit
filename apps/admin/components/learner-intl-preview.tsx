"use client";

import { getLearnerMessages, resolveLearnerLocale } from "@courselit/learner-i18n";
import type { ReactNode } from "react";
import { IntlErrorCode, IntlProvider } from "use-intl";

/**
 * Learner-side translations for what the admin renders from the storefront:
 * page blocks call `useTranslations`, which throws without a provider. Pass
 * the school's language so previews read like the live site (any value;
 * unknown ones mean English).
 */
export function LearnerIntlPreview({
  locale,
  children,
}: {
  locale?: unknown;
  children: ReactNode;
}) {
  const resolved = resolveLearnerLocale(locale);
  return (
    <IntlProvider
      locale={resolved}
      messages={getLearnerMessages(resolved)}
      onError={(error) => {
        // Dates use the browser's time zone, as on the storefront.
        if (error.code === IntlErrorCode.ENVIRONMENT_FALLBACK) return;
        console.error(error);
      }}
    >
      {children}
    </IntlProvider>
  );
}
