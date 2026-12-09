"use client";

import type { ThemeStyle } from "@frontlit/page-builder/models";
import { Text2 } from "@frontlit/page-builder/primitives";
import { BookOpen, Check, Hash } from "lucide-react";
import { useBlocksText } from "../../i18n";
import { planUnlocks } from "../shared/plan-comparison";
import type { CourseLitPlan } from "../shared/types";

/** How many unlocks a plan card names before summing up the rest. */
const SHOWN_UNLOCKS = 6;

/** The products and spaces a community plan opens, as a short list. */
export function PlanUnlockList({
  plan,
  theme,
}: {
  plan: CourseLitPlan;
  theme: ThemeStyle;
}) {
  const { t } = useBlocksText();
  const unlocks = planUnlocks(plan);
  if (unlocks.length === 0) return null;
  const shown = unlocks.slice(0, SHOWN_UNLOCKS);
  const more = unlocks.length - shown.length;
  return (
    <ul aria-label={t("planIncludes")} className="mt-1 flex flex-col gap-1">
      {shown.map((unlock) => {
        const Icon =
          unlock.kind === "space" ? Hash : unlock.kind === "product" ? BookOpen : Check;
        return (
          <li key={`${unlock.kind}-${unlock.id}`}>
            <Text2 theme={theme} className="flex items-center gap-1.5">
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">
                {unlock.kind === "all-products" ? t("everyProduct") : unlock.name}
              </span>
            </Text2>
          </li>
        );
      })}
      {more > 0 ? (
        <li>
          <Text2 theme={theme}>{t("moreIncluded", { count: more })}</Text2>
        </li>
      ) : null}
    </ul>
  );
}
