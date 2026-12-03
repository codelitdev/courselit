"use client";

import Link from "next/link";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";

export default function NotFound() {
  const t = useTranslations("layout");
  return (
    <main className="flex min-h-[400px] flex-col items-center justify-center p-6 text-center">
      <LearnerHeader2 className="mb-2">{t("notFoundTitle")}</LearnerHeader2>
      <LearnerText2 className="mb-4 text-muted-foreground">{t("notFoundBody")}</LearnerText2>
      <Button asChild>
        <Link href="/">{t("returnHome")}</Link>
      </Button>
    </main>
  );
}
