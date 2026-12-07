"use client";

import {
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock3,
  Folder,
  LockKeyhole,
} from "lucide-react";
import Link from "next/link";
import { CourseLitBadge } from "@/components/courselit-badge";
import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { LearnerSchoolLogo } from "@/components/layout/learner-school-logo";
import type { LearnerLesson } from "@/components/lesson-viewer";
import { LearnerText2 } from "@/components/themed-page-builder";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import { cn } from "@/lib/utils";

export type CourseViewerSection = {
  id: string;
  title: string;
  position: number;
  dripEnabled: boolean;
  dripType: "relative-date" | "exact-date" | null;
  dripDelaySeconds: number | null;
  dripAt: string | null;
};

export type CourseViewerProduct = {
  id: string;
  slug?: string;
  title: string;
  kind: "course" | "download";
  enrolled?: boolean;
  discussions: boolean;
  discussionSpaceId?: string | null;
  sections: CourseViewerSection[];
  lessons: LearnerLesson[];
};

export type CourseViewerEntryPoint = "product" | "dashboard";

export function courseViewerEntryPointFromParam(value: string | null) {
  return value === "dashboard" ? "dashboard" : "product";
}

export function courseViewerExitHref(
  productSlug: string,
  entryPoint: CourseViewerEntryPoint,
) {
  return entryPoint === "dashboard"
    ? "/dashboard/products"
    : `/p/${encodeURIComponent(productSlug)}`;
}

export function courseViewerHref(
  path: string,
  previewToken: string | null,
  entryPoint?: CourseViewerEntryPoint,
) {
  const pathWithEntryPoint =
    entryPoint === "dashboard"
      ? `${path}${path.includes("?") ? "&" : "?"}from=dashboard`
      : path;
  return previewToken
    ? `${pathWithEntryPoint}#preview=${encodeURIComponent(previewToken)}`
    : pathWithEntryPoint;
}

function isLessonLocked(
  lesson: LearnerLesson,
  previewToken: string | null,
  enrolled = false,
) {
  if (previewToken) return false;
  const hasContent = Boolean(
    lesson.mediaId || (lesson.content && Object.keys(lesson.content).length > 0),
  );
  return !hasContent || (lesson.requiresEnrollment && !enrolled);
}

function sectionAvailability(
  section: CourseViewerSection,
  lessons: LearnerLesson[],
  previewToken: string | null,
) {
  if (previewToken || !section.dripEnabled) return null;
  const nextLesson = lessons
    .filter((lesson) => lesson.availableAt)
    .sort((left, right) =>
      String(left.availableAt).localeCompare(String(right.availableAt)),
    )[0];
  if (!nextLesson?.availableAt) return null;

  const availableAt = new Date(nextLesson.availableAt);
  if (Number.isNaN(availableAt.getTime()) || availableAt <= new Date()) return null;
  return section.dripType === "relative-date"
    ? {
        kind: "days" as const,
        days: Math.max(1, Math.ceil((availableAt.getTime() - Date.now()) / 86_400_000)),
      }
    : { kind: "date" as const, date: availableAt };
}

function LessonStatusIcon({
  lesson,
  completedLessonIds,
  previewToken,
  enrolled,
}: {
  lesson: LearnerLesson;
  completedLessonIds: ReadonlySet<string>;
  previewToken: string | null;
  enrolled: boolean;
}) {
  const t = useTranslations("course");
  if (previewToken) return null;
  if (isLessonLocked(lesson, previewToken, enrolled)) {
    return <LockKeyhole aria-label={t("sidebar.locked")} className="size-3.5" />;
  }
  return completedLessonIds.has(lesson.id) ? (
    <CheckCircle2 aria-label={t("sidebar.completed")} className="size-3.5 text-primary" />
  ) : (
    <Circle aria-label={t("sidebar.notCompleted")} className="size-3.5" />
  );
}

export function CourseViewerSidebar({
  product,
  previewToken,
  completedLessonIds,
  user,
  basePath,
  homeHref = "/dashboard/products",
  entryPoint,
}: {
  product: CourseViewerProduct;
  previewToken: string | null;
  completedLessonIds: ReadonlySet<string>;
  user: { email: string; schoolId: string } | null;
  basePath?: string;
  homeHref?: string;
  entryPoint?: CourseViewerEntryPoint;
}) {
  const t = useTranslations("course");
  const format = useFormatter();
  const theme = useSchoolThemeStyle();
  const logoRadius = theme.interactives?.card?.border?.radius ?? "rounded-md";
  const pathname = usePathname();
  const resolvedBasePath =
    basePath ?? `/dashboard/courses/${encodeURIComponent(product.id)}`;
  const sections = useMemo(
    () => [...product.sections].sort((left, right) => left.position - right.position),
    [product.sections],
  );
  const lessonsBySection = useMemo(() => {
    const grouped = new Map<string, LearnerLesson[]>();
    for (const lesson of product.lessons) {
      if (!lesson.sectionId) continue;
      const current = grouped.get(lesson.sectionId) ?? [];
      current.push(lesson);
      grouped.set(lesson.sectionId, current);
    }
    return grouped;
  }, [product.lessons]);
  const unsectionedLessons = product.lessons.filter((lesson) => !lesson.sectionId);

  function lessonItem(lesson: LearnerLesson) {
    const href = courseViewerHref(
      `${resolvedBasePath}/${encodeURIComponent(lesson.id)}`,
      previewToken,
      entryPoint,
    );
    const active = pathname === `${resolvedBasePath}/${encodeURIComponent(lesson.id)}`;
    return (
      <SidebarMenuSubItem key={lesson.id}>
        <SidebarMenuSubButton asChild isActive={active}>
          <Link href={href}>
            <BookOpen className="size-3.5 shrink-0" />
            <LearnerText2
              component="span"
              className="min-w-0 flex-1 truncate"
              title={lesson.title}
            >
              {lesson.title}
            </LearnerText2>
            <LessonStatusIcon
              lesson={lesson}
              completedLessonIds={completedLessonIds}
              previewToken={previewToken}
              enrolled={Boolean(product.enrolled)}
            />
          </Link>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
    );
  }

  function sectionItem(section: CourseViewerSection, lessons: LearnerLesson[]) {
    const availability = sectionAvailability(section, lessons, previewToken);
    return (
      <Collapsible key={section.id} defaultOpen className="group/collapsible">
        <SidebarGroup className="py-1">
          <SidebarGroupLabel asChild className="h-auto min-h-8 px-0">
            <CollapsibleTrigger className="w-full rounded-md px-2 py-1.5 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground">
              <Folder className="size-4 shrink-0" />
              <LearnerText2
                component="span"
                className="min-w-0 flex-1 truncate text-left"
              >
                {section.title}
              </LearnerText2>
              {availability ? (
                <LearnerText2
                  component="span"
                  className="flex shrink-0 items-center gap-1 text-muted-foreground"
                >
                  <Clock3 className="size-3" />
                  {availability.kind === "days"
                    ? t("sidebar.availableInDays", { days: availability.days })
                    : format.dateTime(availability.date, { dateStyle: "medium" })}
                </LearnerText2>
              ) : null}
              <ChevronRight className="ml-auto size-4 shrink-0 transition-transform group-data-[state=open]/collapsible:rotate-90" />
            </CollapsibleTrigger>
          </SidebarGroupLabel>
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenuSub>{lessons.map(lessonItem)}</SidebarMenuSub>
            </SidebarGroupContent>
          </CollapsibleContent>
        </SidebarGroup>
      </Collapsible>
    );
  }

  return (
    <Sidebar variant="floating" collapsible="offcanvas" className="bg-background">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href={homeHref}>
                <div
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center bg-sidebar-primary text-sidebar-primary-foreground",
                    logoRadius,
                  )}
                >
                  <LearnerSchoolLogo className="size-8 object-contain" />
                </div>
                <LearnerText2 component="span" className="truncate font-semibold">
                  {product.title}
                </LearnerText2>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="gap-0">
        {sections.map((section) =>
          sectionItem(section, lessonsBySection.get(section.id) ?? []),
        )}
        {unsectionedLessons.length > 0
          ? sectionItem(
              {
                id: "unsectioned",
                title: t("sidebar.otherLessons"),
                position: Number.MAX_SAFE_INTEGER,
                dripEnabled: false,
                dripType: null,
                dripDelaySeconds: null,
                dripAt: null,
              },
              unsectionedLessons,
            )
          : null}
      </SidebarContent>
      <CourseLitBadge className="py-2 group-data-[collapsible=icon]:hidden" />
    </Sidebar>
  );
}
