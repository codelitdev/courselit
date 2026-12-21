"use client";

import {
  createContext,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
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

export function joinClassNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

function tabId(baseId: string, value: string) {
  return `${baseId}-tab-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function panelId(baseId: string, value: string) {
  return `${baseId}-panel-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

// One row at every width: tabs that don't fit scroll sideways instead of
// wrapping onto uneven rows.
const TAB_LIST_CLASS =
  "relative flex min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]";

/** Which edges of a scrolling row have more content beyond them. */
export function scrollEdges({
  scrollLeft,
  scrollWidth,
  clientWidth,
}: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): { start: boolean; end: boolean } {
  // Browsers report fractional positions, so allow a pixel of slack.
  const start = scrollLeft > 1;
  const end = scrollLeft + clientWidth < scrollWidth - 1;
  return { start, end };
}

const EDGE_FADE_CLASS = {
  both: "[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]",
  start: "[mask-image:linear-gradient(to_right,transparent,black_2rem)]",
  end: "[mask-image:linear-gradient(to_left,transparent,black_2rem)]",
} as const;

/**
 * The tab row. Fades an edge when more tabs are hidden past it, and keeps
 * the active tab scrolled into view.
 */
function ScrollingTabList({
  activeKey,
  itemsKey,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  activeKey: string;
  /** Changes when the set of tabs changes, such as tabs that appear once
   * permissions load: the row's own size stays the same then. */
  itemsKey: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const update = () => setEdges(scrollEdges(list));
    update();
    list.addEventListener("scroll", update, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>('[data-state="active"]');
    if (active) {
      // Scroll only the row, never the page. The row is the offset parent.
      const start = active.offsetLeft;
      const end = start + active.offsetWidth;
      if (start < list.scrollLeft) list.scrollLeft = start;
      else if (end > list.scrollLeft + list.clientWidth)
        list.scrollLeft = end - list.clientWidth;
    }
    setEdges(scrollEdges(list));
  }, [activeKey, itemsKey]);

  const fade =
    edges.start && edges.end
      ? EDGE_FADE_CLASS.both
      : edges.start
        ? EDGE_FADE_CLASS.start
        : edges.end
          ? EDGE_FADE_CLASS.end
          : null;

  return (
    <div ref={ref} className={joinClassNames(TAB_LIST_CLASS, fade, className)} {...props}>
      {children}
    </div>
  );
}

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

/** A tab's icon, label and badge, shared by the tab bars and `PlatformSectionNav`. */
export function TabInner({ item }: { item: PlatformTabItem }) {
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
      <ScrollingTabList
        activeKey={activeValue}
        itemsKey={items.map((item) => item.value).join(" ")}
        className={listClassName}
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
      </ScrollingTabList>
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
      <ScrollingTabList
        activeKey={value}
        itemsKey={items.map((item) => item.value).join(" ")}
        className={listClassName}
      >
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
      </ScrollingTabList>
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
