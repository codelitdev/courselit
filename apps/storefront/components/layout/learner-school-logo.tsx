"use client";

import { useTranslations } from "use-intl";
import { LearnerCardImage } from "@/components/themed-page-builder";
import { cn } from "@/lib/utils";
import { useSchoolBrand, useSchoolThemeStyle } from "@/lib/school-theme-context";

export function LearnerSchoolLogo({ className }: { className?: string }) {
  const { logoUrl, logoAlt } = useSchoolBrand();
  const t = useTranslations("layout");
  const theme = useSchoolThemeStyle();
  const radius = theme.interactives?.card?.border?.radius ?? "rounded-md";
  const wrapperClassName = cn("block overflow-hidden", className, radius);

  if (logoUrl) {
    return (
      <span className={wrapperClassName}>
        <LearnerCardImage
          src={logoUrl}
          alt={logoAlt || t("schoolLogo")}
          className="size-full object-cover"
        />
      </span>
    );
  }

  // No logo uploaded: show nothing rather than CourseLit artwork.
  return null;
}
