"use client";

import { Check, ChevronsUpDown, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import type { CourseLitPermission } from "@courselit/api-contract/team-permissions";
import { CourseLitLogo } from "@/components/layout/courselit-logo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/codelit/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { NETWORK_ERROR_MESSAGE, responseMessage } from "@/lib/response-message";

export type School = {
  id: string;
  name: string;
  subdomain?: string;
  storefrontHost?: string | null;
  storefrontOrigin?: string | null;
  /** The currency the school's prices are in. */
  currency?: string;
  status?: string;
  permissions?: readonly CourseLitPermission[];
  selected?: boolean;
  isOwner?: boolean;
  website?: {
    logo: { url: string; thumbnailUrl?: string | null } | null;
  };
};

function SchoolMark({ school, className }: { school?: School; className?: string }) {
  const logo = school?.website?.logo;
  return (
    <div
      className={`flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-md bg-[var(--primary-soft)] ${className ?? ""}`}
    >
      {logo ? (
        <img
          src={logo.url}
          alt=""
          className="size-full object-cover"
        />
      ) : (
        <CourseLitLogo className="size-full" />
      )}
    </div>
  );
}

export function TeamSwitcher({
  schools,
  currentSchoolId,
  canCreateSchool = false,
}: {
  schools: School[];
  currentSchoolId: string | null;
  canCreateSchool?: boolean;
}) {
  const { isMobile } = useSidebar();
  const [switching, setSwitching] = useState(false);

  const currentSchool =
    schools.find((s) => s.id === currentSchoolId) ??
    schools.find((s) => s.selected) ??
    schools[0];

  const title = currentSchool?.name ?? "Choose a school";
  const subtitle = currentSchool
    ? currentSchool.storefrontHost
      ? currentSchool.storefrontHost
      : "Active school"
    : "No active school";

  async function handleSelectSchool(schoolId: string) {
    if (schoolId === currentSchool?.id || switching) return;
    setSwitching(true);
    try {
      const response = await fetch("/api/school/select", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ schoolId }),
      });
      if (response.ok) {
        window.location.reload();
      } else {
        toast.error(await responseMessage(response, "Unable to switch schools."));
      }
    } catch {
      toast.error(NETWORK_ERROR_MESSAGE);
    } finally {
      setSwitching(false);
    }
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <SchoolMark school={currentSchool} className="size-8" />
              <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {subtitle}
                </span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-64"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Schools
            </DropdownMenuLabel>
            {schools.length === 0 ? (
              <div className="px-2 py-2 text-sm text-muted-foreground">
                No schools available.
              </div>
            ) : (
              schools.map((school) => {
                const isSelected = school.id === currentSchool?.id;
                return (
                  <DropdownMenuItem
                    key={school.id}
                    onClick={() => void handleSelectSchool(school.id)}
                    className="gap-2 p-2 cursor-pointer flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <SchoolMark school={school} className="size-6 border text-xs font-medium" />
                      <div className="flex flex-col min-w-0 flex-1">
                        <span className="min-w-0 truncate text-sm font-medium">
                          {school.name}
                        </span>
                        {school.storefrontHost && (
                          <span className="truncate text-xs text-muted-foreground">
                            {school.storefrontHost}
                          </span>
                        )}
                      </div>
                    </div>
                    {isSelected && <Check className="size-4 text-primary shrink-0" />}
                  </DropdownMenuItem>
                );
              })
            )}
            {canCreateSchool ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild className="gap-2 p-2">
                  <Link href="/onboarding/setup?new=1">
                    <div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
                      <Plus className="size-4" />
                    </div>
                    <div className="font-medium text-muted-foreground">Add school</div>
                  </Link>
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
