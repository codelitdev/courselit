"use client";

import { liveSessionPhase } from "@courselit/lesson-content";
import { CalendarPlus, Download, Video } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  LearnerButton,
  LearnerCaption,
  LearnerInset,
  LearnerText1,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  type CalendarEvent,
  googleCalendarUrl,
  icsFile,
  icsFileName,
  type LearnerLiveSession,
  PROVIDER_NAMES,
  relativeStart,
  sessionTimeRange,
} from "@/lib/live-session";

/** Re-checks the phase twice a minute, so the Join button appears on time. */
const TICK_MS = 30_000;

function useNow(): Date | null {
  // Null until mounted: times depend on the learner's clock and time zone,
  // which the server doesn't know.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function downloadIcs(event: CalendarEvent, uid: string) {
  const blob = new Blob([icsFile({ ...event, uid, now: new Date() })], {
    type: "text/calendar;charset=utf-8",
  });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = icsFileName(event.title);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

/**
 * A scheduled live call in a lesson page: when it is, in the learner's own
 * time zone, calendar links before it, a Join button from 15 minutes before
 * the start until the end, and a note once it's over. Readers of a free
 * preview get no link from the API and are asked to enroll instead.
 */
export function LessonLiveSession({
  session,
  title,
  uid,
}: {
  session: LearnerLiveSession;
  /** The lesson title, used for the calendar event. */
  title: string | null;
  /** Stable across reloads, so a re-added calendar event replaces the old one. */
  uid: string;
}) {
  const t = useTranslations("course.liveSession");
  const locale = useLocale();
  const now = useNow();
  const phase = now
    ? liveSessionPhase(session.start, session.durationMinutes, now)
    : null;
  const providerName =
    session.provider === "other" ? null : PROVIDER_NAMES[session.provider];

  const calendarEvent = (): CalendarEvent => {
    // Without the fragment: a preview link carries its token there.
    const page = `${window.location.origin}${window.location.pathname}${window.location.search}`;
    const eventTitle = title || t("title");
    const details = [
      session.url ? t("calendarJoin", { url: session.url }) : null,
      t("calendarLesson", { url: page }),
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      title: eventTitle,
      start: session.start,
      end: session.end,
      details,
      location: session.url ?? page,
    };
  };

  return (
    <LearnerInset className="grid gap-3" data-live-session="">
      <div className="flex items-start gap-3">
        <Video aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
        {/* The page renderer spaces every paragraph; inside the block the gap does that. */}
        <div className="grid min-w-0 flex-1 gap-1">
          <LearnerText1 className="m-0!">{t("title")}</LearnerText1>
          {now ? (
            <LearnerText2 className="m-0!">
              {sessionTimeRange(session.start, session.end, locale)}
            </LearnerText2>
          ) : null}
          {now && phase ? (
            <LearnerCaption className="text-muted-foreground">
              {phase === "ended"
                ? t("ended")
                : now < session.start
                  ? t("startsIn", {
                      relative: relativeStart(session.start, now, locale),
                    })
                  : t("happeningNow")}
            </LearnerCaption>
          ) : null}
        </div>
      </div>
      {phase === "open" ? (
        session.url ? (
          <LearnerButton asChild className="w-fit">
            <a href={session.url} target="_blank" rel="noopener noreferrer">
              <Video aria-hidden className="size-4" />
              {providerName ? t("joinOn", { provider: providerName }) : t("join")}
            </a>
          </LearnerButton>
        ) : (
          <LearnerCaption className="text-muted-foreground">
            {t("enrollToJoin")}
          </LearnerCaption>
        )
      ) : null}
      {phase === "upcoming" ? (
        <>
          <div className="flex flex-wrap gap-2">
            <LearnerButton
              variant="outline"
              size="sm"
              onClick={() =>
                window.open(
                  googleCalendarUrl(calendarEvent()),
                  "_blank",
                  "noopener,noreferrer",
                )
              }
            >
              <CalendarPlus aria-hidden className="size-4" />
              {t("addToGoogle")}
            </LearnerButton>
            <LearnerButton
              variant="outline"
              size="sm"
              onClick={() => downloadIcs(calendarEvent(), uid)}
            >
              <Download aria-hidden className="size-4" />
              {t("downloadIcs")}
            </LearnerButton>
          </div>
          <LearnerCaption className="text-muted-foreground">
            {session.url ? t("joinOpens") : t("enrollToJoin")}
          </LearnerCaption>
        </>
      ) : null}
    </LearnerInset>
  );
}
