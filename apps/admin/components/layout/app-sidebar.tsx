"use client";

import type { CourseLitPermission } from "@courselit/api-contract/team-permissions";
import {
  BadgeDollarSign,
  Box,
  CalendarDays,
  Contact,
  Globe,
  LibraryBig,
  LifeBuoy,
  Mail,
  MessageCircleHeart,
  Settings,
  Target,
} from "lucide-react";
import { type NavItem, NavMain } from "@/components/layout/nav-main";
import { type CurrentAccount, NavUser } from "@/components/layout/nav-user";
import { type School, TeamSwitcher } from "@/components/layout/team-switcher";
import { OnboardingNavItem } from "@/components/onboarding/checklist/onboarding-nav-item";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { hasAnySchoolPermission, hasSchoolPermission } from "@/lib/school-permissions";

type PermissionedNavItem = NavItem & {
  requiredPermission?: CourseLitPermission;
  /** Shown when the member holds at least one of these. */
  anyPermissions?: readonly CourseLitPermission[];
  items?: PermissionedNavItem[];
};

const CREATE_NAV: PermissionedNavItem[] = [
  { href: "/", label: "Overview", icon: Target },
  {
    href: "/products",
    label: "Products",
    icon: Box,
    requiredPermission: "products:read",
  },
  {
    href: "/community",
    label: "Community",
    icon: MessageCircleHeart,
    requiredPermission: "communities:read",
  },
  {
    href: "/events",
    label: "Events",
    icon: CalendarDays,
    anyPermissions: ["products:read", "communities:read"],
  },
  {
    href: "/contacts",
    label: "Contacts",
    icon: Contact,
    requiredPermission: "contacts:read",
  },
  {
    href: "#",
    label: "Sales",
    icon: BadgeDollarSign,
    items: [
      {
        href: "/sales/discount-codes",
        label: "Discount codes",
        requiredPermission: "commerce:read",
      },
    ],
  },
  {
    href: "#",
    label: "Marketing",
    icon: Mail,
    items: [
      {
        href: "/marketing/broadcasts",
        label: "Broadcasts",
        requiredPermission: "contacts:read",
      },
      {
        href: "/marketing/sequences",
        label: "Sequences",
        requiredPermission: "contacts:read",
      },
      {
        href: "/marketing/templates",
        label: "Templates",
        requiredPermission: "contacts:read",
      },
      {
        href: "/marketing/settings",
        label: "Settings",
        requiredPermission: "contacts:read",
      },
    ],
  },
  {
    href: "#",
    label: "Website",
    icon: Globe,
    items: [
      {
        href: "/website/pages",
        label: "Pages",
        requiredPermission: "storefront:read",
      },
      {
        href: "/website/blogs",
        label: "Blogs",
        requiredPermission: "storefront:read",
      },
      {
        href: "/website/settings",
        label: "Settings",
        requiredPermission: "storefront:read",
      },
    ],
  },
];

const SECONDARY_NAV: PermissionedNavItem[] = [
  { href: "/support", label: "Support", icon: LifeBuoy },
  {
    href: "/media",
    label: "Media library",
    icon: LibraryBig,
    requiredPermission: "media:read",
  },
  { href: "/settings", label: "Settings", icon: Settings },
];

function filterNav(
  items: readonly PermissionedNavItem[],
  school: School | null,
): PermissionedNavItem[] {
  return items.flatMap((item) => {
    if (
      item.requiredPermission &&
      !hasSchoolPermission(school, item.requiredPermission)
    ) {
      return [];
    }
    if (item.anyPermissions && !hasAnySchoolPermission(school, item.anyPermissions)) {
      return [];
    }
    if (!item.items) return [item];
    const children = filterNav(item.items, school);
    return children.length > 0 ? [{ ...item, items: children }] : [];
  });
}

export function AppSidebar({
  schools,
  account,
  canCreateSchool = false,
}: {
  schools: School[];
  account: CurrentAccount | null;
  /** False on a self-hosted installation that already has its one school. */
  canCreateSchool?: boolean;
}) {
  const currentSchoolId =
    schools.find((school) => school.selected)?.id ?? schools[0]?.id ?? null;

  const currentSchool =
    schools.find((school) => school.id === currentSchoolId) ??
    schools.find((school) => school.selected) ??
    schools[0] ??
    null;
  const createNav = filterNav(CREATE_NAV, currentSchool);
  // Settings are a school's: without one the page only opens the setup wizard.
  const secondaryNav = filterNav(SECONDARY_NAV, currentSchool).filter(
    (item) => currentSchool || item.href !== "/settings",
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <TeamSwitcher
          schools={schools}
          currentSchoolId={currentSchoolId}
          canCreateSchool={canCreateSchool}
        />
      </SidebarHeader>

      <SidebarContent>
        <OnboardingNavItem />
        <NavMain items={createNav} />
        <div className="mt-auto">
          <NavMain items={secondaryNav} />
        </div>
      </SidebarContent>

      <SidebarFooter>
        <NavUser
          account={account}
          billingSchoolId={currentSchool?.isOwner ? currentSchool.id : null}
        />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
