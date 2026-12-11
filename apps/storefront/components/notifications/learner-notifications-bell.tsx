"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import type { notificationSchema } from "@courselit/api-contract";
import { Bell, Check, ChevronLeft, ChevronRight, Inbox } from "lucide-react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerCaption,
  LearnerHeader4,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  backoffDelay,
  createSingleFlight,
  shouldRefreshOnFocus,
} from "@/lib/notification-sync";
import { requestJson } from "@/lib/request-json";

type Notification = z.infer<typeof notificationSchema>;
const PAGE_SIZE = 10;

function learnerNotificationHref(href: string) {
  if (href.startsWith("/dashboard/community/") || href.startsWith("/community/")) {
    return "/dashboard";
  }
  if (href.startsWith("/courses/"))
    return `/dashboard${href}`;
  return href;
}

export function LearnerNotificationsBell() {
  const router = useRouter();
  const t = useTranslations("dashboard.notifications");
  const format = useFormatter();
  const errorText = useLearnerErrorMessage();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageCursors, setPageCursors] = useState<(string | null)[]>([null]);
  const lastLoadedAt = useRef(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  const load = useCallback(async (cursor: string | null = null, page = 1) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) params.set("cursor", cursor);
      const body = await requestJson<{
        items: Notification[];
        nextCursor: string | null;
        total: number;
      }>(`/api/v1/learner/notifications?${params.toString()}`);
      setItems(body.items);
      setNextCursor(body.nextCursor);
      setTotal(body.total);
      setPageNumber(page);
      setPageCursors((current) => {
        const updated = current.slice(0, page);
        updated[page - 1] = cursor;
        return updated;
      });
    } catch (caught) {
      setError(
        errorText(caught, t("loadError")),
      );
    } finally {
      lastLoadedAt.current = Date.now();
      setLoading(false);
    }
  }, [t]);
  // Mount, focus and stream recovery can all ask at once; they share one
  // request for the first page.
  const refresh = useMemo(() => createSingleFlight(() => load()), [load]);

  // No timer: the stream pushes new notifications. Focus or showing the tab
  // catches up, at most every 15 seconds.
  useEffect(() => {
    void refresh();
    const refreshIfStale = () => {
      if (
        shouldRefreshOnFocus({
          visible: document.visibilityState === "visible",
          lastLoadedAt: lastLoadedAt.current,
          now: Date.now(),
        })
      ) {
        void refresh();
      }
    };
    window.addEventListener("focus", refreshIfStale);
    document.addEventListener("visibilitychange", refreshIfStale);
    return () => {
      window.removeEventListener("focus", refreshIfStale);
      document.removeEventListener("visibilitychange", refreshIfStale);
    };
  }, [refresh]);

  // The stream pushes new notifications. When it fails, it is closed and
  // reopened after a backoff with jitter, with one catch-up fetch before each
  // attempt, so a broken stream polls slowly instead of every 30 seconds. A
  // hidden tab drops the stream and every timer until it is shown again.
  useEffect(() => {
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
      const next = new EventSource("/api/v1/learner/notifications/stream");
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
          void refresh();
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
  }, [refresh]);

  async function markRead(item: Notification) {
    if (item.readAt) return;
    const updated = await requestJson<Notification>(
      `/api/v1/learner/notifications/${encodeURIComponent(item.id)}/read`,
      { method: "PATCH", body: JSON.stringify({}) },
    );
    setItems((current) =>
      current.map((entry) => (entry.id === updated.id ? updated : entry)),
    );
  }

  async function markAllRead() {
    await requestJson("/api/v1/learner/notifications/read-all", {
      method: "POST",
      body: JSON.stringify({}),
    });
    const readAt = new Date().toISOString();
    setItems((current) =>
      current.map((item) => ({ ...item, readAt: item.readAt ?? readAt })),
    );
  }

  async function openNotification(item: Notification) {
    try {
      await markRead(item);
    } finally {
      setOpen(false);
      if (item.href) router.push(learnerNotificationHref(item.href));
    }
  }

  function nextPage() {
    if (!nextCursor || loading) return;
    void load(nextCursor, pageNumber + 1);
  }

  function previousPage() {
    if (pageNumber === 1 || loading) return;
    void load(pageCursors[pageNumber - 2] ?? null, pageNumber - 1);
  }

  const hasUnread = items.some((item) => !item.readAt);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <LearnerButton
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t("open")}
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          if (!open) void load();
        }}
        className="relative size-9 p-0"
      >
        <Bell className="size-4" />
        {hasUnread ? (
          <LearnerBadge
            variant="destructive"
            className="absolute top-1 right-1 size-2 rounded-full p-0 bg-red-500"
            aria-hidden="true"
          />
        ) : null}
      </LearnerButton>
      {open && mounted
        ? createPortal(
            <LearnerCard
              aria-label={t("title")}
              className="fixed top-16 right-4 z-50 w-96 max-w-[calc(100vw-2rem)] overflow-hidden p-0"
            >
              <LearnerCardContent className="flex items-center justify-between gap-2 border-b px-4 py-2">
                <LearnerHeader4>{t("title")}</LearnerHeader4>
                {hasUnread ? (
                  <LearnerButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void markAllRead()}
                    className="h-7 shrink-0 px-2 text-xs"
                  >
                    <Check className="size-3" /> {t("readAll")}
                  </LearnerButton>
                ) : null}
              </LearnerCardContent>
              <LearnerCardContent className="max-h-96 overflow-y-auto p-0">
                {loading ? (
                  <CourseLitLoading label={t("loading")} className="px-5 py-8" />
                ) : null}
                {error ? (
                  <LearnerText2 className="px-5 py-8 text-center text-sm text-destructive">
                    {error}
                  </LearnerText2>
                ) : null}
                {!loading && !error && items.length === 0 ? (
                  <LearnerCardContent className="grid justify-items-center gap-2 py-8 text-center">
                    <Inbox className="size-8" />
                    <LearnerText2>{t("empty")}</LearnerText2>
                  </LearnerCardContent>
                ) : null}
                {!loading && !error
                  ? items.map((item) => (
                      <LearnerButton
                        type="button"
                        key={item.id}
                        variant="ghost"
                        onClick={() => void openNotification(item)}
                        className={`flex h-auto w-full flex-col items-start justify-start rounded-none border-b px-4 py-3 text-left whitespace-normal last:border-b-0 ${item.readAt ? "bg-muted/40" : ""}`}
                      >
                        <LearnerText2
                          component="span"
                          className="block w-full text-sm font-medium leading-5"
                        >
                          {item.title}
                        </LearnerText2>
                        <LearnerText2
                          component="span"
                          className="mt-1 block w-full text-sm leading-5 text-muted-foreground"
                        >
                          {item.body}
                        </LearnerText2>
                        <LearnerCaption
                          className="mt-2 block w-full"
                          title={format.dateTime(new Date(item.createdAt), {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        >
                          {format.relativeTime(new Date(item.createdAt), new Date())}
                        </LearnerCaption>
                      </LearnerButton>
                    ))
                  : null}
              </LearnerCardContent>
              {items.length > 0 ? (
                <LearnerCardContent className="flex items-center justify-between gap-1 border-t px-2 py-2">
                  <LearnerButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pageNumber === 1 || loading}
                    onClick={previousPage}
                    className="h-8 px-2 text-xs"
                  >
                    <ChevronLeft className="size-3" /> {t("previous")}
                  </LearnerButton>
                  <LearnerText2
                    component="span"
                    className="whitespace-nowrap text-xs text-muted-foreground"
                  >
                    {t("page", { page: pageNumber, total: totalPages })}
                  </LearnerText2>
                  <LearnerButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!nextCursor || loading}
                    onClick={nextPage}
                    className="h-8 px-2 text-xs"
                  >
                    {t("next")} <ChevronRight className="size-3" />
                  </LearnerButton>
                </LearnerCardContent>
              ) : null}
            </LearnerCard>,
            document.body,
          )
        : null}
    </>
  );
}
