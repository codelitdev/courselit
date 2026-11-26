"use client";

import { Bell, Receipt, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "use-intl";
import { LearnerButton } from "@/components/themed-page-builder";

const ACCOUNT_TABS = [
  { href: "/dashboard/account/profile", label: "profile", icon: UserRound },
  {
    href: "/dashboard/account/notifications",
    label: "notifications",
    icon: Bell,
  },
  { href: "/dashboard/account/purchases", label: "purchases", icon: Receipt },
] as const;

export function LearnerAccountTabs() {
  const pathname = usePathname();
  const t = useTranslations("account.tabs");

  return (
    <nav aria-label={t("label")} className="flex flex-wrap gap-2">
      {ACCOUNT_TABS.map((tab) => {
        const active = pathname === tab.href;
        const Icon = tab.icon;
        return (
          <LearnerButton
            key={tab.href}
            asChild
            size="sm"
            variant={active ? "secondary" : "ghost"}
          >
            <Link href={tab.href} aria-current={active ? "page" : undefined}>
              <Icon />
              {t(tab.label)}
            </Link>
          </LearnerButton>
        );
      })}
    </nav>
  );
}
