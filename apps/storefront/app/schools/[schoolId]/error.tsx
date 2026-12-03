"use client";

import { useEffect } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("layout");
  useEffect(() => {
    console.error(error);
  }, [error]);

  // The error's own message is English and may be internal, so learners see a
  // translated one.
  return (
    <main className="flex min-h-[400px] flex-col items-center justify-center p-6 text-center">
      <LearnerHeader2 className="mb-2">{t("errorTitle")}</LearnerHeader2>
      <LearnerText2 className="mb-4 max-w-md text-muted-foreground">
        {t("errorBody")}
      </LearnerText2>
      <Button onClick={() => reset()}>{t("tryAgain")}</Button>
    </main>
  );
}
