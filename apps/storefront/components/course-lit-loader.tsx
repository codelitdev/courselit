"use client";

import { Loader } from "@codelitdev/design-system";
import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";

type CourseLitLoadingProps = {
  /** Screen-reader text; "Loading" in the school's language by default. */
  label?: string;
  className?: string;
  size?: number;
};

/** Icon-only CourseLit loading state for storefront surfaces. */
export function CourseLitLoading({ label, className, size = 48 }: CourseLitLoadingProps) {
  const t = useTranslations("common");
  const text = label ?? t("loading");
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={text}
      className={cn("flex items-center justify-center gap-2", className)}
    >
      <CourseLitLoadingIcon size={size} label={text} />
    </div>
  );
}

export function CourseLitLoadingIcon({
  size = 16,
  label,
}: {
  size?: number;
  label?: string;
}) {
  const t = useTranslations("common");
  return (
    <span className="inline-flex shrink-0 text-primary" aria-hidden="true">
      <Loader product="courselit" size={size} label={label ?? t("loading")} />
    </span>
  );
}
