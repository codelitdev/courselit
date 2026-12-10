"use client";

import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "use-intl";
import { useNow, useViewerTimeZone } from "@/components/events/event-parts";
import { LearnerButton } from "@/components/themed-page-builder";
import {
  eventHref,
  type LearnerEvent,
  nextSummaryEvent,
  relativeEventDay,
} from "@/lib/events";

/**
 * The next event on one line ("Live Q&A · Tomorrow, 17:00"), linking to its
 * page. Renders nothing without an event that is still on.
 */
export function UpcomingEventChip({ events }: { events: readonly LearnerEvent[] }) {
  const t = useTranslations("events");
  const locale = useLocale();
  const zone = useViewerTimeZone();
  const now = useNow();
  const event = nextSummaryEvent(events);
  if (!event || !zone || !now) return null;

  const start = new Date(event.startsAt);
  const day = relativeEventDay(start, now, zone);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  }).format(start);
  const when =
    day === "today"
      ? t("summaryToday", { time })
      : day === "tomorrow"
        ? t("summaryTomorrow", { time })
        : new Intl.DateTimeFormat(locale, {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone: zone,
          }).format(start);

  return (
    <LearnerButton
      asChild
      variant="outline"
      size="sm"
      className="min-w-0 flex-1 justify-start"
    >
      <Link
        href={eventHref(event, "dashboard")}
        aria-label={t("summaryLabel", { title: event.title, when })}
      >
        <CalendarDays className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate">
          {event.title}
          <span className="text-muted-foreground"> · {when}</span>
        </span>
      </Link>
    </LearnerButton>
  );
}
