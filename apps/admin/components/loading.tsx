"use client";

import { Loader } from "@codelitdev/design-system";
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
} from "react";
import { AdminShellContext } from "@/components/layout/admin-shell-context";
import { cn } from "@/lib/utils";

type LoadingProps = {
  label?: string;
  className?: string;
  size?: number;
};

/** The standard icon-only CourseLit loading state used by the admin application. */
const InlineLoadingContext = createContext(false);

/**
 * Keeps loading states inside `children` in place. Use it around the content
 * of a page whose own navigation stays on screen (sections, tabs): without
 * it, a `CourseLitLoading` anywhere in the content covers the whole page,
 * navigation included, with the shell's loading screen.
 */
export function InlineLoadingScope({ children }: { children: ReactNode }) {
  return (
    <InlineLoadingContext.Provider value={true}>
      {children}
    </InlineLoadingContext.Provider>
  );
}

export function CourseLitLoading({
  label = "Loading",
  className,
  size = 48,
}: LoadingProps) {
  const shell = useContext(AdminShellContext);
  const inline = useContext(InlineLoadingContext);
  const id = useId();
  const coverPage = Boolean(shell) && !inline;

  useLayoutEffect(() => {
    if (!shell || !coverPage) return;
    shell.registerPageLoading(id, label);
    return () => shell.clearPageLoading(id);
  }, [coverPage, id, label, shell]);

  if (coverPage) return null;

  return <CourseLitInlineLoading label={label} className={className} size={size} />;
}

export function CourseLitInlineLoading({
  label = "Loading",
  className,
  size = 48,
}: LoadingProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={cn(
        "flex items-center justify-center gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <CourseLitLoadingIcon size={size} />
    </div>
  );
}

export function CourseLitLoadingIcon({ size = 16 }: { size?: number }) {
  return (
    <span className="inline-flex shrink-0 text-primary" aria-hidden="true">
      <Loader product="courselit" size={size} />
    </span>
  );
}
