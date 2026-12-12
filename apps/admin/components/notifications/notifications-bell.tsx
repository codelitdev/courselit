"use client";

import { Bell, Check, Inbox } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CourseLitInlineLoading } from "@/components/loading";
import { shouldDismiss } from "@/lib/dismiss-on-outside";
import {
  backoffDelay,
  createSingleFlight,
  shouldRefreshOnFocus,
} from "@/lib/notification-sync";

type Notification = {
  id: string;
  title: string;
  body: string;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

const PAGE_SIZE = 10;

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function NotificationsBell() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Escape or a press outside closes the panel, like the app's other popovers.
  useEffect(() => {
    if (!open) return;
    function onEvent(event: KeyboardEvent | PointerEvent) {
      if (!shouldDismiss(event as { type: string; key?: string; target: unknown }, containerRef.current)) return;
      setOpen(false);
      if (event.type === "keydown") triggerRef.current?.focus();
    }
    document.addEventListener("keydown", onEvent);
    document.addEventListener("pointerdown", onEvent);
    return () => {
      document.removeEventListener("keydown", onEvent);
      document.removeEventListener("pointerdown", onEvent);
    };
  }, [open]);

  const schoolIdRef = useRef<string | null>(null);
  const lastLoadedAt = useRef(0);

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let currentSchoolId = schoolIdRef.current;
      if (!currentSchoolId) {
        const schoolsResponse = await fetch("/api/v1/schools", {
          cache: "no-store",
          credentials: "include",
        });
        if (!schoolsResponse.ok) throw new Error("Unable to load notifications.");
        const schoolsBody = (await schoolsResponse.json()) as {
          items?: Array<{ id: string; selected?: boolean }>;
        };
        currentSchoolId =
          schoolsBody.items?.find((school) => school.selected)?.id ??
          schoolsBody.items?.[0]?.id ??
          null;
        schoolIdRef.current = currentSchoolId;
        setSchoolId(currentSchoolId);
      }
      if (!currentSchoolId) return;
      const response = await fetch(`/api/v1/notifications?limit=${PAGE_SIZE}`, {
        cache: "no-store",
        credentials: "include",
        headers: { "x-school-id": currentSchoolId },
      });
      const body = (await response.json().catch(() => null)) as {
        items?: Notification[];
        message?: string;
      } | null;
      if (!response.ok)
        throw new Error(body?.message ?? "Unable to load notifications.");
      setItems(body?.items ?? []);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to load notifications.",
      );
    } finally {
      lastLoadedAt.current = Date.now();
      setLoading(false);
    }
  }, []);
  // Mount, focus, the dropdown and stream recovery can all ask at once; they
  // share a single request.
  const load = useMemo(() => createSingleFlight(fetchNotifications), [fetchNotifications]);

  useEffect(() => {
    void load();
    const refreshIfStale = () => {
      if (
        shouldRefreshOnFocus({
          visible: document.visibilityState === "visible",
          lastLoadedAt: lastLoadedAt.current,
          now: Date.now(),
        })
      ) {
        void load();
      }
    };
    window.addEventListener("focus", refreshIfStale);
    document.addEventListener("visibilitychange", refreshIfStale);
    return () => {
      window.removeEventListener("focus", refreshIfStale);
      document.removeEventListener("visibilitychange", refreshIfStale);
    };
  }, [load]);

  // The stream pushes new notifications. When it fails, it is closed and
  // reopened after a backoff with jitter, with one catch-up fetch before each
  // attempt, so a broken stream polls slowly instead of in bursts. A hidden
  // tab drops the stream and every timer until it is shown again.
  useEffect(() => {
    if (!schoolId) return;
    let stream: EventSource | null = null;
    let retryTimer: number | undefined;
    let attempt = 0;
    const onNotification = (event: Event) => {
      try {
        const notification = JSON.parse(
          (event as MessageEvent<string>).data,
        ) as Notification;
        setItems((current) => [
          notification,
          ...current.filter((item) => item.id !== notification.id),
        ]);
      } catch {
        // The catch-up fetch remains the recovery path if an event is malformed.
      }
    };
    const disconnect = () => {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      if (!stream) return;
      stream.removeEventListener("notification", onNotification);
      stream.close();
      stream = null;
    };
    const connect = () => {
      if (stream || document.visibilityState !== "visible") return;
      const next = new EventSource(
        `/api/v1/notifications/stream?schoolId=${encodeURIComponent(schoolId)}`,
      );
      stream = next;
      next.addEventListener("notification", onNotification);
      next.onopen = () => {
        attempt = 0;
      };
      next.onerror = () => {
        // Take over from the browser's own fixed-interval retries.
        disconnect();
        attempt += 1;
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          if (document.visibilityState !== "visible") return;
          void load();
          connect();
        }, backoffDelay(attempt));
      };
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") connect();
      else disconnect();
    };
    connect();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      disconnect();
    };
  }, [load, schoolId]);

  async function markRead(item: Notification) {
    if (!schoolId || item.readAt) return;
    const response = await fetch(
      `/api/v1/notifications/${encodeURIComponent(item.id)}/read`,
      {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({}),
      },
    );
    if (response.ok) {
      const updated = (await response.json()) as Notification;
      setItems((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
    }
  }

  async function markAllRead() {
    if (!schoolId) return;
    const response = await fetch("/api/v1/notifications/read-all", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "x-school-id": schoolId },
      body: JSON.stringify({}),
    });
    if (response.ok) {
      const readAt = new Date().toISOString();
      setItems((current) =>
        current.map((item) => ({ ...item, readAt: item.readAt ?? readAt })),
      );
    }
  }

  async function openNotification(item: Notification) {
    await markRead(item);
    setOpen(false);
    if (item.href) router.push(item.href);
  }

  const hasUnread = items.some((item) => !item.readAt);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label="View notifications"
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          if (!open) void load();
        }}
        className="relative inline-flex size-9 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Bell className="size-4" />
        {hasUnread ? (
          <span
            className="absolute top-1 right-1 size-2 rounded-full bg-red-500"
            aria-hidden="true"
          />
        ) : null}
      </button>
      {open ? (
        <div className="absolute top-11 right-0 z-50 w-80 overflow-hidden rounded-[var(--radius)] border bg-popover text-popover-foreground shadow-[var(--shadow-popover)]">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="text-sm font-semibold">Notifications</h2>
            {hasUnread ? (
              <button
                type="button"
                onClick={() => void markAllRead()}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Check className="size-3" /> Read all
              </button>
            ) : null}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {loading ? (
              <CourseLitInlineLoading label="Loading notifications…" className="px-4 py-8" />
            ) : null}
            {error ? (
              <p className="px-4 py-8 text-center text-sm text-destructive">{error}</p>
            ) : null}
            {!loading && !error && items.length === 0 ? (
              <div className="grid justify-items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
                <Inbox className="size-8" />
                <span>No new notifications</span>
              </div>
            ) : null}
            {!loading && !error
              ? items.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => void openNotification(item)}
                    className={`block w-full border-b px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-muted ${item.readAt ? "bg-muted/40" : ""}`}
                  >
                    <span className="block text-sm font-medium">{item.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {item.body}
                    </span>
                    <time
                      className="mt-2 block text-[11px] text-muted-foreground"
                      dateTime={item.createdAt}
                    >
                      {formatDate(item.createdAt)}
                    </time>
                  </button>
                ))
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
