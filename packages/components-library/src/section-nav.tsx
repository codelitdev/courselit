"use client";

import { type ElementType, type ReactNode, useId } from "react";
import {
  joinClassNames,
  type PlatformTabItem,
  platformTabClassName,
  TabInner,
} from "./tabs";

/*
 * Grouped section navigation for pages with many sections, such as the
 * school's Settings. On wide screens the groups sit in a column beside the
 * open section. On narrow screens the page shows either the grouped list or
 * one section with a link back to the list, the way phone settings apps do.
 *
 * Every section is a link, so each one has its own URL, works with the
 * browser's back button and can be linked to from elsewhere.
 */

export type PlatformSectionNavItem = PlatformTabItem & { href: string };

export type PlatformSectionNavGroup = {
  /** Shown above the group's sections. Leave out for an unlabeled group. */
  label?: ReactNode;
  /** A stable React key; defaults to the group's position. */
  key?: string;
  items: readonly PlatformSectionNavItem[];
};

/** The groups that have a section to show, such as after permission checks. */
export function visibleSectionGroups(
  groups: readonly PlatformSectionNavGroup[],
): PlatformSectionNavGroup[] {
  return groups.filter((group) => group.items.length > 0);
}

function ChevronRight() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="ml-auto size-4 shrink-0 text-muted-foreground"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function ChevronLeft() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0"
      aria-hidden="true"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

const FOCUS_CLASS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * The grouped sections on their own. `sidebar` is a column of section pills
 * with the open one highlighted; `list` is a full-width list of rows with
 * chevrons, for choosing a section on a narrow screen.
 */
export function PlatformSectionNav({
  groups,
  value,
  ariaLabel,
  variant = "sidebar",
  className,
  linkComponent: LinkComponent = "a",
}: {
  groups: readonly PlatformSectionNavGroup[];
  /** The open section; leave out when none is open. */
  value?: string | null;
  ariaLabel: string;
  variant?: "sidebar" | "list";
  className?: string;
  /** The app's router link (such as Next's `Link`) for client-side navigation. */
  linkComponent?: ElementType;
}) {
  const baseId = useId();

  return (
    <nav
      aria-label={ariaLabel}
      className={joinClassNames(
        "flex min-w-0 flex-col",
        variant === "sidebar" ? "gap-5" : "gap-6",
        className,
      )}
    >
      {visibleSectionGroups(groups).map((group, index) => {
        const labelId = `${baseId}-group-${index}`;
        return (
          <div key={group.key ?? index} className="flex min-w-0 flex-col gap-2">
            {group.label ? (
              <p
                id={labelId}
                className={joinClassNames(
                  "m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase",
                  variant === "sidebar" ? "px-3.5" : "px-1",
                )}
              >
                {group.label}
              </p>
            ) : null}
            <ul
              aria-labelledby={group.label ? labelId : undefined}
              className={joinClassNames(
                "m-0 flex list-none flex-col p-0",
                variant === "sidebar"
                  ? "gap-1"
                  : "divide-y divide-border overflow-hidden rounded-[var(--radius)] border border-border bg-card",
              )}
            >
              {group.items.map((item) => {
                const active = variant === "sidebar" && item.value === value;
                return (
                  <li key={item.value} className="min-w-0">
                    <LinkComponent
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      aria-disabled={item.disabled || undefined}
                      data-state={active ? "active" : "inactive"}
                      className={
                        variant === "sidebar"
                          ? joinClassNames(platformTabClassName(active), "w-full")
                          : joinClassNames(
                              "flex min-h-12 w-full items-center gap-3 px-4 text-sm font-medium text-foreground no-underline transition-colors hover:bg-muted",
                              "aria-disabled:pointer-events-none aria-disabled:opacity-50",
                              FOCUS_CLASS,
                              "focus-visible:-outline-offset-2",
                            )
                      }
                      onClick={
                        item.disabled
                          ? (event: { preventDefault(): void }) =>
                              event.preventDefault()
                          : undefined
                      }
                    >
                      <TabInner item={item} />
                      {variant === "list" ? <ChevronRight /> : null}
                    </LinkComponent>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/**
 * A page of grouped sections: the section column beside the open section on
 * wide screens, and on narrow screens either the grouped list
 * (`mobileView="list"`) or the open section with a link back to the list
 * (`mobileView="section"`). Pass the open section's content as `children`.
 *
 * The page decides `mobileView` from its URL, typically `list` when the URL
 * names no section, so the same link opens the same thing on every screen.
 */
export function PlatformSectionLayout({
  groups,
  value,
  ariaLabel,
  mobileView,
  backHref,
  backLabel,
  className,
  linkComponent: LinkComponent = "a",
  children,
}: {
  groups: readonly PlatformSectionNavGroup[];
  /** The open section, highlighted in the wide-screen column. */
  value: string;
  ariaLabel: string;
  mobileView: "list" | "section";
  /** Where the narrow-screen back link goes: the URL that shows the list. */
  backHref: string;
  backLabel: ReactNode;
  className?: string;
  linkComponent?: ElementType;
  children: ReactNode;
}) {
  return (
    <div
      className={joinClassNames(
        "min-w-0 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-8",
        className,
      )}
    >
      <div className="hidden lg:sticky lg:top-6 lg:block">
        <PlatformSectionNav
          groups={groups}
          value={value}
          ariaLabel={ariaLabel}
          linkComponent={LinkComponent}
        />
      </div>
      {mobileView === "list" ? (
        <div className="lg:hidden">
          <PlatformSectionNav
            groups={groups}
            ariaLabel={ariaLabel}
            variant="list"
            linkComponent={LinkComponent}
          />
        </div>
      ) : null}
      <div
        className={joinClassNames(
          "min-w-0",
          mobileView === "list" && "hidden lg:block",
        )}
      >
        {mobileView === "section" ? (
          <LinkComponent
            href={backHref}
            className={joinClassNames(
              "mb-4 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-muted-foreground no-underline hover:text-foreground lg:hidden",
              FOCUS_CLASS,
            )}
          >
            <ChevronLeft />
            {backLabel}
          </LinkComponent>
        ) : null}
        {children}
      </div>
    </div>
  );
}
