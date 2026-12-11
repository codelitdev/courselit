"use client";

import {
  createContext,
  type ElementType,
  type ReactNode,
  useContext,
  useId,
  useState,
} from "react";

/*
 * The admin has two kinds of tab bars, each with one look:
 * - Section tabs (`PlatformTabs`, `PlatformTabNav`): pills that switch
 *   between the sections of a page, such as a product's Overview, Content
 *   and Settings, or the school's Settings.
 * - Filters (`PlatformSegmentedFilter`): a segmented control that narrows a
 *   list on the page, such as Upcoming, Past and Drafts.
 */

export type PlatformTabItem = {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** A small count after the label, such as unread reports. */
  badge?: ReactNode;
  /** Spoken in place of the badge, such as "3 drafts". */
  badgeLabel?: string;
};

type PlatformTabContextValue = {
  activeValue: string;
  baseId: string;
};

const PlatformTabContext = createContext<PlatformTabContextValue | null>(null);

function joinClassNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

function tabId(baseId: string, value: string) {
  return `${baseId}-tab-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function panelId(baseId: string, value: string) {
  return `${baseId}-panel-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

const TAB_LIST_CLASS =
  "flex min-w-0 flex-wrap items-center gap-1.5 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:pb-1";

/** The section-tab pill, shared by `PlatformTabs` and `PlatformTabNav`. */
export function platformTabClassName(active: boolean) {
  return joinClassNames(
    "inline-flex h-11 flex-none items-center gap-2 rounded-[var(--radius)] border-0 px-3.5 text-sm whitespace-nowrap no-underline transition-colors",
    "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
    "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
    "aria-disabled:pointer-events-none aria-disabled:opacity-50",
    active
      ? "bg-[var(--primary-soft)] font-semibold text-foreground"
      : "font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
  );
}

function TabInner({ item }: { item: PlatformTabItem }) {
  return (
    <>
      {item.icon ? (
        <span
          className="inline-flex size-[17px] shrink-0 items-center justify-center [&>svg]:size-[17px]"
          aria-hidden="true"
        >
          {item.icon}
        </span>
      ) : null}
      <span>{item.label}</span>
      {item.badge !== undefined && item.badge !== null && item.badge !== false ? (
        <span
          className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground"
          aria-label={item.badgeLabel}
        >
          {item.badge}
        </span>
      ) : null}
    </>
  );
}

export function PlatformTabs({
  items,
  value,
  defaultValue,
  onValueChange,
  ariaLabel,
  className,
  listClassName,
  children,
}: {
  items: readonly PlatformTabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  ariaLabel: string;
  className?: string;
  listClassName?: string;
  children?: ReactNode;
}) {
  const firstValue = items[0]?.value ?? "";
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue ?? firstValue);
  const activeValue = value ?? uncontrolledValue;
  const baseId = useId();

  function select(valueToSelect: string) {
    if (value === undefined) setUncontrolledValue(valueToSelect);
    onValueChange?.(valueToSelect);
  }

  return (
    <div className={joinClassNames("w-full", className)} data-slot="tabs">
      <div
        className={joinClassNames(TAB_LIST_CLASS, listClassName)}
        role="tablist"
        aria-label={ariaLabel}
      >
        {items.map((item) => {
          const active = item.value === activeValue;
          return (
            <button
              key={item.value}
              id={tabId(baseId, item.value)}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={panelId(baseId, item.value)}
              data-state={active ? "active" : "inactive"}
              disabled={item.disabled}
              className={platformTabClassName(active)}
              onClick={() => select(item.value)}
            >
              <TabInner item={item} />
            </button>
          );
        })}
      </div>
      <PlatformTabContext.Provider value={{ activeValue, baseId }}>
        {children}
      </PlatformTabContext.Provider>
    </div>
  );
}

export function PlatformTabsContent({
  value,
  children,
  className,
}: {
  value: string;
  children: ReactNode;
  className?: string;
}) {
  const context = useContext(PlatformTabContext);
  if (!context) {
    throw new Error("PlatformTabsContent must be used inside PlatformTabs");
  }
  const active = context.activeValue === value;

  return (
    <div
      id={panelId(context.baseId, value)}
      role="tabpanel"
      aria-labelledby={tabId(context.baseId, value)}
      hidden={!active}
      className={joinClassNames("min-w-0 outline-none", className)}
    >
      {children}
    </div>
  );
}

/**
 * Section tabs that are links, one route per section. Pass the app's router
 * link (such as Next's `Link`) as `linkComponent` for client-side navigation.
 */
export function PlatformTabNav({
  items,
  value,
  ariaLabel,
  className,
  listClassName,
  linkComponent: LinkComponent = "a",
}: {
  items: readonly (PlatformTabItem & { href: string })[];
  value: string;
  ariaLabel: string;
  className?: string;
  listClassName?: string;
  linkComponent?: ElementType;
}) {
  return (
    <nav className={joinClassNames("min-w-0", className)} aria-label={ariaLabel}>
      <div className={joinClassNames(TAB_LIST_CLASS, listClassName)}>
        {items.map((item) => {
          const active = item.value === value;
          return (
            <LinkComponent
              key={item.value}
              href={item.href}
              aria-current={active ? "page" : undefined}
              aria-disabled={item.disabled || undefined}
              data-state={active ? "active" : "inactive"}
              className={platformTabClassName(active)}
              onClick={
                item.disabled ? (event: { preventDefault(): void }) => event.preventDefault() : undefined
              }
            >
              <TabInner item={item} />
            </LinkComponent>
          );
        })}
      </div>
    </nav>
  );
}

/** A segmented control for filtering a list, such as Upcoming, Past and Drafts. */
export function PlatformSegmentedFilter<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  items: readonly { value: T; label: ReactNode; count?: number | string | null }[];
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={joinClassNames(
        "inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-muted p-1",
        className,
      )}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-state={active ? "active" : "inactive"}
            onClick={() => onChange(item.value)}
            className={joinClassNames(
              "inline-flex flex-none items-center gap-2 rounded-md px-3 py-1.5 text-sm whitespace-nowrap transition-colors",
              "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              active
                ? "bg-card font-medium text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {item.count !== undefined && item.count !== null ? (
              <span
                className={joinClassNames(
                  "rounded-full px-1.5 text-xs",
                  active && "bg-[var(--primary-soft)] text-primary",
                )}
              >
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
