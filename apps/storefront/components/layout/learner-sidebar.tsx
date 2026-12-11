"use client";

import {
  Bell,
  Bookmark,
  CalendarDays,
  ChevronsUpDown,
  Home,
  Trophy,
  Lock,
  LogOut,
  MessageCircle,
  Package,
  Receipt,
  UserRound,
  Users,
} from "lucide-react";
import Link from "next/link";
import { CourseLitBadge } from "@/components/courselit-badge";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { useLearnerCommunityDirectory } from "@/components/communities/use-learner-community-directory";
import { useLearnerUnreadMessages } from "@/components/communities/use-learner-unread-messages";
import { LearnerSchoolLogo } from "@/components/layout/learner-school-logo";
import { type NavItem, NavMain } from "@/components/layout/nav-main";
import {
  LearnerDropdownMenu,
  LearnerDropdownMenuContent,
  LearnerDropdownMenuItem,
  LearnerDropdownMenuLabel,
  LearnerDropdownMenuSeparator,
  LearnerDropdownMenuTrigger,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { signOutLearner } from "@/lib/learner-sign-in";
import { requestJson } from "@/lib/request-json";
import { sidebarCommunitySpaces } from "@/lib/locked-spaces";
import { spaceIconFor } from "@/lib/space-icons";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";
import { useSchoolBrand, useSchoolThemeStyle } from "@/lib/school-theme-context";
import { unreadBadge } from "@/lib/direct-messages";
import { cn } from "@/lib/utils";

type LearnerSpace = {
  id: string;
  name: string;
  /** The course this space is the discussion of; null for a community space. */
  productId: string | null;
  /** The space's icon name (see @courselit/api-contract/space-icons). */
  logo?: string | null;
  position?: number;
};

function displayNameFor(user: { email: string; name?: string | null }) {
  return user.name?.trim() || user.email;
}

function initialsFor(displayName: string, email: string) {
  const initials = displayName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.slice(0, 1))
    .join("");
  return (initials || email.slice(0, 1) || "L").toUpperCase();
}

export function LearnerSidebar({
  user,
  loading = false,
}: {
  user: { email: string; name?: string | null; schoolId: string } | null;
  loading?: boolean;
}) {
  const { isMobile } = useSidebar();
  const t = useTranslations("layout");
  const theme = useSchoolThemeStyle();
  // The member directory shows only to members while the community has it on.
  const { directory } = useLearnerCommunityDirectory(Boolean(user));
  const nav: NavItem[] = [
    { href: "/dashboard", label: t("navHome"), icon: Home },
    { href: "/dashboard/products", label: t("navProducts"), icon: Package },
    ...(directory?.profile?.directoryEnabled
      ? [{ href: "/dashboard/members", label: t("navMembers"), icon: Users }]
      : []),
    { href: "/dashboard/events", label: t("navEvents"), icon: CalendarDays },
    // Points, streaks and challenges show while the owner has them on.
    ...(directory?.profile?.gamificationEnabled
      ? [{ href: "/dashboard/leaderboard", label: t("navLeaderboard"), icon: Trophy }]
      : []),
  ];
  // Direct messages show while the community has them on for this learner.
  const tMessages = useTranslations("community.directMessages");
  const messages = useLearnerUnreadMessages(Boolean(user));
  if (messages?.enabled) {
    const badge = unreadBadge(messages.unread);
    nav.push({
      href: "/dashboard/messages",
      label: t("navMessages"),
      icon: MessageCircle,
      badge,
      ariaLabel: badge
        ? `${t("navMessages")}, ${tMessages("unreadConversations", { count: messages.unread })}`
        : undefined,
    });
  }
  const [spaces, setSpaces] = useState<LearnerSpace[]>([]);
  // Saved posts are community posts, so the entry shows once a space opens.
  if (spaces.length > 0)
    nav.push({ href: "/dashboard/saved", label: t("navSaved"), icon: Bookmark });
  /** Community spaces the member's plan doesn't open, shown locked (#985). */
  const [lockedSpaces, setLockedSpaces] = useState<LearnerSpace[]>([]);
  const { title: schoolTitle, subtitle: schoolSubtitle } = useSchoolBrand();
  const displayName = user ? displayNameFor(user) : "";
  const initials = user ? initialsFor(displayName, user.email) : "";
  const brandTitle = schoolTitle?.trim() || "CourseLit";
  // The school's own tagline only; no filler when it has none.
  const brandSubtitle = schoolSubtitle?.trim() || null;
  const logoRadius = theme.interactives?.card?.border?.radius ?? "rounded-md";

  useEffect(() => {
    if (!user) return;
    let active = true;
    const load = () =>
      void requestJson<{ items: LearnerSpace[]; locked?: LearnerSpace[] }>(
        "/api/v1/learner/spaces",
      )
        .then((body) => {
          if (!active) return;
          setSpaces(body.items);
          setLockedSpaces(body.locked ?? []);
        })
        .catch(() => {
          // The sidebar should remain usable when the spaces request fails.
        });
    load();
    // Joining or leaving a community changes which spaces the learner can open.
    window.addEventListener(LEARNER_ACCESS_CHANGED, load);
    return () => {
      active = false;
      window.removeEventListener(LEARNER_ACCESS_CHANGED, load);
    };
  }, [user]);

  const toNav = (space: LearnerSpace): NavItem => ({
    href: `/dashboard/s/${encodeURIComponent(space.id)}`,
    label: space.name,
    icon: spaceIconFor(space.logo),
  });
  // Course discussions get their own group, apart from the community's spaces.
  const spaceNav = sidebarCommunitySpaces(spaces, lockedSpaces).map((space) =>
    space.locked ? { ...toNav(space), icon: Lock } : toNav(space),
  );
  const courseDiscussionNav = spaces.filter((space) => space.productId).map(toNav);

  return (
    <Sidebar
      collapsible="icon"
      mobileTitle={t("sidebarTitle")}
      mobileDescription={t("sidebarDescription")}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div
                className={cn(
                  "flex aspect-square size-8 shrink-0 items-center justify-center bg-sidebar-accent text-sidebar-accent-foreground",
                  logoRadius,
                )}
              >
                <LearnerSchoolLogo className="size-8 object-contain" />
              </div>
              <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                <LearnerText2 component="span" className="truncate font-medium">
                  {brandTitle}
                </LearnerText2>
                {brandSubtitle ? (
                  <LearnerText2
                    component="span"
                    className="truncate text-xs text-muted-foreground"
                  >
                    {brandSubtitle}
                  </LearnerText2>
                ) : null}
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <NavMain items={nav} />
        {spaceNav.length > 0 ? <NavMain label={t("spaces")} items={spaceNav} /> : null}
        {courseDiscussionNav.length > 0 ? (
          <NavMain label={t("courseDiscussions")} items={courseDiscussionNav} />
        ) : null}
      </SidebarContent>

      <SidebarFooter>
        {/* Above the account menu, so the menu stays at the very bottom. */}
        <CourseLitBadge className="group-data-[collapsible=icon]:hidden" />
        <SidebarMenu>
          <SidebarMenuItem>
            {user ? (
              <LearnerDropdownMenu>
              <LearnerDropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-sm font-semibold text-sidebar-accent-foreground">
                    {initials}
                  </div>
                  <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                    <LearnerText2 component="span" className="truncate font-medium">
                      {displayName}
                    </LearnerText2>
                    <LearnerText2
                      component="span"
                      className="truncate text-xs text-muted-foreground"
                    >
                      {t("learner")}
                    </LearnerText2>
                  </div>
                  <ChevronsUpDown className="ml-auto size-4" />
                </SidebarMenuButton>
              </LearnerDropdownMenuTrigger>
              <LearnerDropdownMenuContent
                className="w-64"
                side={isMobile ? "bottom" : "right"}
                align="end"
                sideOffset={4}
              >
                <LearnerDropdownMenuLabel className="p-0 font-normal">
                  <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-sm font-semibold text-sidebar-accent-foreground">
                      {initials}
                    </div>
                    <div className="grid min-w-0 flex-1 leading-tight">
                      <LearnerText2 component="span" className="truncate font-medium">
                        {displayName}
                      </LearnerText2>
                      <LearnerText2
                        component="span"
                        className="truncate text-xs text-muted-foreground"
                      >
                        {t("learner")}
                      </LearnerText2>
                    </div>
                  </div>
                </LearnerDropdownMenuLabel>
                <LearnerDropdownMenuSeparator />
                <LearnerDropdownMenuItem asChild>
                  <Link href="/dashboard/account/profile">
                    <UserRound />
                    <LearnerText2 component="span">{t("account")}</LearnerText2>
                  </Link>
                </LearnerDropdownMenuItem>
                <LearnerDropdownMenuItem asChild>
                  <Link href="/dashboard/account/notifications">
                    <Bell />
                    <LearnerText2 component="span">{t("notifications")}</LearnerText2>
                  </Link>
                </LearnerDropdownMenuItem>
                <LearnerDropdownMenuItem asChild>
                  <Link href="/dashboard/account/purchases">
                    <Receipt />
                    <LearnerText2 component="span">{t("purchases")}</LearnerText2>
                  </Link>
                </LearnerDropdownMenuItem>
                <LearnerDropdownMenuSeparator />
                <LearnerDropdownMenuItem
                  onClick={async () => {
                    await signOutLearner();
                    window.location.replace("/");
                  }}
                >
                  <LogOut />
                  <LearnerText2 component="span">{t("logOut")}</LearnerText2>
                </LearnerDropdownMenuItem>
              </LearnerDropdownMenuContent>
              </LearnerDropdownMenu>
            ) : (
              <SidebarMenuButton size="lg" disabled aria-label={t("loadingAccount")}>
                <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-sidebar-accent-foreground">
                  {loading ? <CourseLitLoadingIcon size={16} /> : null}
                </div>
                <div className="grid min-w-0 flex-1 gap-1 text-left">
                  <span className="h-3 w-24 rounded bg-sidebar-accent" />
                  <span className="h-2 w-16 rounded bg-sidebar-accent" />
                </div>
              </SidebarMenuButton>
            )}
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail label={t("toggleSidebar")} />
    </Sidebar>
  );
}
