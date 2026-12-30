"use client";

import { useEffect, useState } from "react";
import type { LimitUsage } from "@/components/settings/usage-meters";

/**
 * This month's marketing email against the plan, reread when `refreshKey`
 * changes. Only the owner may see usage, so it stays null for the rest of the
 * team, and while it can't be read.
 */
export function useMarketingAllowance(
  school: { id: string; isOwner?: boolean } | null,
  refreshKey: string | number = 0,
): LimitUsage | null {
  const [usage, setUsage] = useState<LimitUsage | null>(null);
  const schoolId = school?.isOwner ? school.id : null;
  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    void fetch("/api/v1/school/billing/usage", {
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { items?: LimitUsage[] } | null) => {
        const found = body?.items?.find((item) => item.key === "marketing_emails_month");
        if (active && found) setUsage(found);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [schoolId, refreshKey]);
  return usage;
}

export function AllowanceNote({ children }: { children: string | null }) {
  if (!children) return null;
  return (
    <p
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
    >
      {children}
    </p>
  );
}
