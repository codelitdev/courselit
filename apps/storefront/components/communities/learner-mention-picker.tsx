"use client";

import { MENTION_SUGGESTIONS_LIMIT } from "@courselit/api-contract/community-mentions";
import type { mentionSuggestionSchema } from "@courselit/api-contract";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import {
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerButton,
  LearnerPopover,
  LearnerPopoverAnchor,
  LearnerPopoverContent,
  LearnerText2,
} from "@/components/themed-page-builder";
import type {
  ActiveMentionQuery,
  MentionPickerController,
} from "@/lib/community-mention-extension";
import { insertMention } from "@/lib/community-mentions";
import { requestJson } from "@/lib/request-json";

type Suggestion = z.infer<typeof mentionSuggestionSchema>;

/** How long typing pauses before the picker searches. */
const SEARCH_DELAY_MS = 150;

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "?"
  );
}

/** The index after `index` when moving by `step` through `count` items, wrapping. */
export function nextMentionIndex(index: number, step: 1 | -1, count: number): number {
  if (count === 0) return 0;
  return (index + step + count) % count;
}

/**
 * The @ picker of one editor: `controller` goes to the editor's mention
 * extension, `picker` is rendered next to the editor. It suggests people the
 * API says the learner may mention (never an email), and is used with the
 * arrow keys, Enter or Tab, and Escape, or by clicking a name.
 */
export function useMentionPicker(): {
  controller: MentionPickerController;
  picker: React.ReactNode;
} {
  const t = useTranslations("community.mentions");
  const listId = useId();
  const [active, setActive] = useState<ActiveMentionQuery | null>(null);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [index, setIndex] = useState(0);
  // Escape closes the picker until the caret leaves this `@`.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const cache = useRef(new Map<string, Suggestion[]>());

  const open = Boolean(active) && active?.from !== dismissedAt;
  const state = useRef({ active, items, index, open });
  state.current = { active, items, index, open };

  function choose(suggestion: Suggestion) {
    const current = state.current.active;
    if (!current) return;
    const tr = insertMention(current.view.state, current, suggestion);
    if (!tr) return;
    current.view.dispatch(tr);
    current.view.focus();
  }

  const controller = useRef<MentionPickerController>({
    onQuery: () => undefined,
    onKeyDown: () => false,
  }).current;
  controller.onQuery = (query) => {
    setActive((previous) => {
      if (
        previous &&
        query &&
        previous.query === query.query &&
        previous.from === query.from &&
        previous.rect.left === query.rect.left &&
        previous.rect.top === query.rect.top
      ) {
        return previous;
      }
      return query;
    });
    if (!query) setDismissedAt(null);
  };
  controller.onKeyDown = (key) => {
    const current = state.current;
    if (!current.open || !current.active) return false;
    if (key === "Escape") {
      setDismissedAt(current.active.from);
      return true;
    }
    if (current.items.length === 0) return false;
    if (key === "ArrowDown" || key === "ArrowUp") {
      setIndex((value) =>
        nextMentionIndex(value, key === "ArrowDown" ? 1 : -1, current.items.length),
      );
      return true;
    }
    if (key === "Enter" || key === "Tab") {
      const suggestion =
        current.items[Math.min(current.index, current.items.length - 1)];
      if (suggestion) choose(suggestion);
      return true;
    }
    return false;
  };

  const query = open ? (active?.query ?? null) : null;
  useEffect(() => {
    if (query === null) return;
    setIndex(0);
    const cached = cache.current.get(query);
    if (cached) {
      setItems(cached);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ limit: String(MENTION_SUGGESTIONS_LIMIT) });
      if (query) params.set("search", query);
      void requestJson<{ items: Suggestion[] }>(
        `/api/v1/learner/mention-suggestions?${params.toString()}`,
      )
        .then((body) => {
          cache.current.set(query, body.items);
          if (live) setItems(body.items);
        })
        .catch(() => {
          if (live) setItems([]);
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  // A name with a space that matches no one is ordinary text, not a mention.
  const hidden = !loading && items.length === 0 && Boolean(query?.includes(" "));

  const picker = (
    <LearnerPopover open={open && !hidden}>
      <LearnerPopoverAnchor asChild>
        <span
          aria-hidden="true"
          style={{
            position: "fixed",
            left: active?.rect.left ?? 0,
            top: active?.rect.top ?? 0,
            height: active ? active.rect.bottom - active.rect.top : 0,
            width: 1,
            pointerEvents: "none",
          }}
        />
      </LearnerPopoverAnchor>
      <LearnerPopoverContent
        className="w-64 p-1"
        align="start"
        side="bottom"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // The popover hears Escape before the editor and cancels it, so the
        // editor's own Escape handling never runs while the list is open.
        onEscapeKeyDown={() => {
          if (active) setDismissedAt(active.from);
        }}
        onInteractOutside={() => {
          if (active) setDismissedAt(active.from);
        }}
      >
        {loading && items.length === 0 ? (
          <LearnerText2
            className="px-2 py-1.5 text-sm text-muted-foreground"
            role="status"
          >
            {t("searching")}
          </LearnerText2>
        ) : items.length === 0 ? (
          <LearnerText2
            className="px-2 py-1.5 text-sm text-muted-foreground"
            role="status"
          >
            {t("empty")}
          </LearnerText2>
        ) : (
          <div
            role="listbox"
            id={listId}
            aria-label={t("label")}
            className="grid gap-0.5"
          >
            {items.map((item, position) => (
              <LearnerButton
                key={item.id}
                type="button"
                role="option"
                aria-selected={position === index}
                variant={position === index ? "secondary" : "ghost"}
                size="sm"
                className="h-auto w-full justify-start gap-2 px-2 py-1.5"
                tabIndex={-1}
                // Keep the caret in the editor.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setIndex(position)}
                onClick={() => choose(item)}
              >
                <LearnerAvatar className="size-6">
                  {item.imageUrl ? (
                    <LearnerAvatarImage src={item.imageUrl} alt="" />
                  ) : null}
                  <LearnerAvatarFallback className="text-xs">
                    {initials(item.name)}
                  </LearnerAvatarFallback>
                </LearnerAvatar>
                <span className="truncate">{item.name}</span>
              </LearnerButton>
            ))}
          </div>
        )}
      </LearnerPopoverContent>
    </LearnerPopover>
  );

  return { controller, picker };
}
