"use client";

import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export type ComboboxOption = { value: string; label: string };

/**
 * CodeLit combobox: a select you can type into to narrow a long list. The
 * trigger matches the Select; the popover holds a search field and the
 * matching options, navigable with the arrow keys and Enter.
 */
export function Combobox<T extends ComboboxOption>({
  id,
  value,
  options,
  onChange,
  filter,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "No matches.",
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: string;
  options: readonly T[];
  onChange: (value: string) => void;
  /** Narrows the options to the typed text; defaults to a label match. */
  filter?: (query: string, options: readonly T[]) => T[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);

  const matches = useMemo(() => {
    if (filter) return filter(query, options);
    const text = query.trim().toLowerCase();
    return text
      ? options.filter((option) => option.label.toLowerCase().includes(text))
      : [...options];
  }, [filter, query, options]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const index = options.findIndex((option) => option.value === value);
    setActive(Math.max(0, index));
  }, [open, options, value]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function choose(option: T | undefined) {
    if (!option) return;
    onChange(option.value);
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={ariaLabel}
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 rounded-[var(--radius)] border border-input bg-card px-3 text-left text-sm text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:shadow-[0_0_0_3px_var(--primary-soft)] disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className={cn("truncate", !selected && "text-muted-foreground")}>
            {selected?.label ?? placeholder}
          </span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-1">
        <input
          // biome-ignore lint/a11y/noAutofocus: the popover opens to search.
          autoFocus
          type="search"
          aria-controls={listId}
          aria-activedescendant={matches[active] ? `${listId}-${active}` : undefined}
          placeholder={searchPlaceholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => Math.min(index + 1, matches.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => Math.max(index - 1, 0));
            } else if (event.key === "Enter") {
              event.preventDefault();
              choose(matches[active]);
            }
          }}
          className="mb-1 h-9 w-full rounded-[calc(var(--radius)-2px)] border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring"
        />
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          className="max-h-64 overflow-y-auto"
        >
          {matches.length === 0 ? (
            <p className="px-2 py-2 text-sm text-muted-foreground">{emptyText}</p>
          ) : (
            matches.map((option, index) => (
              <div
                key={option.value}
                id={`${listId}-${index}`}
                data-index={index}
                role="option"
                tabIndex={-1}
                aria-selected={option.value === value}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                onKeyDown={() => undefined}
                className={cn(
                  "relative flex cursor-default select-none items-center rounded-[var(--radius-sm)] py-1.5 pl-2.5 pr-8 text-sm",
                  index === active && "bg-muted text-foreground",
                )}
              >
                {option.label}
                {option.value === value ? (
                  <CheckIcon aria-hidden className="absolute right-2 size-4" />
                ) : null}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
