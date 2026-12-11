"use client";

import { EVENT_JOIN_WINDOW_MINUTES } from "@courselit/api-contract/events";
import type { TextEditorContent } from "@frontlit/text-editor";
import { TextRenderer } from "@frontlit/text-editor/renderer";
import {
  CalendarPlus,
  Check,
  Download,
  LogIn,
  PlayCircle,
  Video,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import {
  LearnerBadge,
  LearnerButton,
  LearnerCaption,
  LearnerText1,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  eventJoinState,
  eventSignInHref,
  eventTimeRange,
  icsDownloadName,
  type LearnerEvent,
  showsEventTimeZone,
} from "@/lib/events";
import { saveFile } from "@/lib/learner-data";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

/** Re-checks twice a minute, so the Join button appears on time. */
const TICK_MS = 30_000;

/**
 * The viewer's own time zone, known only in the browser: null on the server
 * and the first render, so server-rendered pages show the event's own zone
 * until the page is mounted.
 */
export function useViewerTimeZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);
  return zone;
}

/** The current time, ticking; null until mounted. */
export function useNow(): Date | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * When the event is: in the viewer's time zone, with the event's own zone
 * and time beside it when the clocks differ. Before the viewer's zone is
 * known, the event's own zone.
 */
export function EventTimes({
  event,
  compact = false,
}: {
  event: Pick<LearnerEvent, "startsAt" | "endsAt" | "timeZone">;
  compact?: boolean;
}) {
  const t = useTranslations("events");
  const locale = useLocale();
  const viewerZone = useViewerTimeZone();
  const zone = viewerZone ?? event.timeZone;
  const range = eventTimeRange(event.startsAt, event.endsAt, locale, zone);
  const showEventZone = showsEventTimeZone(event.startsAt, event.timeZone, viewerZone);
  const Primary = compact ? LearnerText2 : LearnerText1;
  return (
    <div className="grid gap-0.5">
      <Primary className="m-0!">
        {viewerZone ? t("yourTime", { time: range }) : `${range} (${event.timeZone})`}
      </Primary>
      {showEventZone ? (
        <LearnerCaption className="text-muted-foreground">
          {t("scheduledIn", {
            zone: event.timeZone,
            time: eventTimeRange(event.startsAt, event.endsAt, locale, event.timeZone),
          })}
        </LearnerCaption>
      ) : null}
    </div>
  );
}

/** Who the event is for, and whether it's cancelled. */
export function EventBadges({
  event,
}: {
  event: Pick<LearnerEvent, "audience" | "product" | "status">;
}) {
  const t = useTranslations("events");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <LearnerBadge variant="secondary">
        {event.audience === "public"
          ? t("audiencePublic")
          : event.audience === "community"
            ? t("audienceCommunity")
            : t("audienceProduct", { product: event.product?.title ?? "" })}
      </LearnerBadge>
      {event.status === "cancelled" ? (
        <LearnerBadge variant="destructive">{t("cancelled")}</LearnerBadge>
      ) : null}
    </div>
  );
}

/** The viewer's RSVP, as a short line. */
export function EventRsvpLabel({ rsvp }: { rsvp: LearnerEvent["rsvp"] }) {
  const t = useTranslations("events");
  if (!rsvp) return null;
  return (
    <LearnerCaption className="inline-flex items-center gap-1 text-muted-foreground">
      {rsvp === "going" ? (
        <Check aria-hidden className="size-3.5" />
      ) : (
        <X aria-hidden className="size-3.5" />
      )}
      {rsvp === "going" ? t("rsvpGoing") : t("rsvpNotGoing")}
    </LearnerCaption>
  );
}

/** An event's description: a rich-text document, or plain text. */
export function EventDescription({ value }: { value: string }) {
  const theme = useSchoolThemeStyle();
  const labels = useTextEditorLabels();
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (parsed.type === "doc" && Array.isArray(parsed.content)) {
      return (
        <TextRenderer
          json={parsed as unknown as TextEditorContent}
          theme={theme}
          labels={labels}
          className="lesson-rich-text"
        />
      );
    }
  } catch {
    // Plain text.
  }
  return <LearnerText2 className="whitespace-pre-line">{value}</LearnerText2>;
}

/** Google Calendar and `.ics` buttons; `calendarPath` is the calendar file operation. */
export function EventCalendarActions({
  event,
  calendarPath,
}: {
  event: Pick<LearnerEvent, "googleCalendarUrl">;
  calendarPath: string;
}) {
  const t = useTranslations("events");
  const errorText = useLearnerErrorMessage();
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setDownloading(true);
    setError(null);
    try {
      const file = await requestJson<{
        fileName: string;
        contentType: string;
        content: string;
      }>(calendarPath);
      saveFile({
        fileName: icsDownloadName(file.fileName),
        contentType: "text/calendar;charset=utf-8",
        bytes: new TextEncoder().encode(file.content),
      });
    } catch (caught) {
      setError(errorText(caught, t("downloadError")));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="grid gap-2">
      <LearnerCaption className="text-muted-foreground">{t("addToCalendar")}</LearnerCaption>
      <div className="flex flex-wrap gap-2">
        <LearnerButton asChild variant="outline" size="sm">
          <a href={event.googleCalendarUrl} target="_blank" rel="noopener noreferrer">
            <CalendarPlus aria-hidden className="size-4" />
            {t("googleCalendar")}
          </a>
        </LearnerButton>
        <LearnerButton
          type="button"
          variant="outline"
          size="sm"
          disabled={downloading}
          onClick={() => void download()}
        >
          <Download aria-hidden className="size-4" />
          {t("downloadIcs")}
        </LearnerButton>
      </div>
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
    </div>
  );
}

/**
 * The Join button while the API gives the link, otherwise why there is
 * none; and the recording once there is one. A visitor who isn't signed in
 * is asked to sign in where the link or the recording would be.
 */
export function EventJoinPanel({ event }: { event: LearnerEvent }) {
  const t = useTranslations("events");
  const locale = useLocale();
  const now = useNow();
  const viewerZone = useViewerTimeZone();
  if (!now) return null;
  const state = eventJoinState(event, now);
  const opensAt = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: viewerZone ?? event.timeZone,
  }).format(new Date(event.joinOpensAt));
  return (
    <div className="grid gap-3">
      {state === "join" && event.joinUrl ? (
        <LearnerButton asChild className="w-fit">
          <a href={event.joinUrl} target="_blank" rel="noopener noreferrer">
            <Video aria-hidden className="size-4" />
            {t("join")}
          </a>
        </LearnerButton>
      ) : state === "signIn" ? (
        <div className="grid gap-2">
          <LearnerText2 className="text-muted-foreground">{t("signInToJoinHint")}</LearnerText2>
          <LearnerButton asChild className="w-fit">
            <Link href={eventSignInHref(event)}>
              <LogIn aria-hidden className="size-4" />
              {t("signInToJoin")}
            </Link>
          </LearnerButton>
        </div>
      ) : (
        <LearnerText2 className="text-muted-foreground">
          {state === "cancelled"
            ? t("cancelledNotice")
            : state === "ended"
              ? t("ended")
              : state === "opensLater"
                ? t("joinOpensAt", { minutes: EVENT_JOIN_WINDOW_MINUTES, time: opensAt })
                : t("noLink")}
        </LearnerText2>
      )}
      {event.recordingUrl ? (
        <LearnerButton asChild variant="outline" className="w-fit">
          <a href={event.recordingUrl} target="_blank" rel="noopener noreferrer">
            <PlayCircle aria-hidden className="size-4" />
            {t("recording")}
          </a>
        </LearnerButton>
      ) : event.signInToWatch ? (
        <LearnerButton asChild variant="outline" className="w-fit">
          <Link href={eventSignInHref(event)}>
            <PlayCircle aria-hidden className="size-4" />
            {t("signInToWatch")}
          </Link>
        </LearnerButton>
      ) : null}
    </div>
  );
}

/** Going / Not going, saved straight away. */
export function EventRsvpButtons({
  event,
  onChange,
}: {
  event: LearnerEvent;
  onChange: (event: LearnerEvent) => void;
}) {
  const t = useTranslations("events");
  const errorText = useLearnerErrorMessage();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!event.canRsvp) return <EventRsvpLabel rsvp={event.rsvp} />;

  async function answer(response: "going" | "not_going") {
    setSaving(true);
    setError(null);
    try {
      onChange(
        await requestJson<LearnerEvent>(
          `/api/v1/learner/events/${encodeURIComponent(event.id)}/rsvp`,
          { method: "PUT", body: JSON.stringify({ response }) },
        ),
      );
    } catch (caught) {
      setError(errorText(caught, t("rsvpError")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-2">
      <LearnerCaption className="text-muted-foreground">{t("rsvpQuestion")}</LearnerCaption>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t("rsvpQuestion")}>
        <LearnerButton
          type="button"
          size="sm"
          variant={event.rsvp === "going" ? "default" : "outline"}
          aria-pressed={event.rsvp === "going"}
          disabled={saving}
          onClick={() => void answer("going")}
        >
          <Check aria-hidden className="size-4" />
          {t("going")}
        </LearnerButton>
        <LearnerButton
          type="button"
          size="sm"
          variant={event.rsvp === "not_going" ? "default" : "outline"}
          aria-pressed={event.rsvp === "not_going"}
          disabled={saving}
          onClick={() => void answer("not_going")}
        >
          <X aria-hidden className="size-4" />
          {t("notGoing")}
        </LearnerButton>
      </div>
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
    </div>
  );
}
