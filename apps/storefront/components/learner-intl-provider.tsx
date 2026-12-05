"use client";

import type { LearnerLocale, LearnerMessages } from "@courselit/learner-i18n";
import type { ReactNode } from "react";
import { IntlErrorCode, IntlProvider } from "use-intl";

/**
 * Translations for client components (`useTranslations`, `useFormatter`) in
 * the school's language. The server passes the messages, so the browser never
 * loads another language's catalogue.
 */
export function LearnerIntlProvider({
  locale,
  messages,
  children,
}: {
  locale: LearnerLocale;
  messages: Partial<LearnerMessages>;
  children: ReactNode;
}) {
  return (
    <IntlProvider
      locale={locale}
      messages={messages}
      onError={(error) => {
        // Dates keep using the browser's time zone, as before translation.
        if (error.code === IntlErrorCode.ENVIRONMENT_FALLBACK) return;
        console.error(error);
      }}
    >
      {children}
    </IntlProvider>
  );
}
