import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import type { ReactNode } from "react";
import { LearnerIntlProvider } from "./learner-intl-provider";

/**
 * For tests that render components using `useTranslations`: all messages in
 * one language (English by default).
 */
export function LearnerIntlTestProvider({
  locale = "en",
  children,
}: {
  locale?: LearnerLocale;
  children: ReactNode;
}) {
  return (
    <LearnerIntlProvider locale={locale} messages={getLearnerMessages(locale)}>
      {children}
    </LearnerIntlProvider>
  );
}
