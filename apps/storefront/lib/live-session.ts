/**
 * The learner side of a Live session block: calendar links and the time
 * text. No React, so it is unit-tested.
 */
import {
  type LiveSessionProvider,
  liveSessionProvider,
  liveSessionStart,
  liveSessionUrl,
} from "@courselit/lesson-content";

export type LearnerLiveSession = {
  start: Date;
  end: Date;
  durationMinutes: number;
  /** Null for readers who aren't enrolled (a free preview). */
  url: string | null;
  provider: LiveSessionProvider;
};

/** A Live session block's attributes as learners use them, or null when incomplete. */
export function readLiveSession(
  attrs: Record<string, unknown>,
): LearnerLiveSession | null {
  const start = liveSessionStart(attrs.startsAt);
  const duration = attrs.duration;
  if (
    !start ||
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return null;
  }
  const url = liveSessionUrl(attrs.url)?.toString() ?? null;
  return {
    start,
    end: new Date(start.getTime() + duration * 60_000),
    durationMinutes: duration,
    url,
    provider: liveSessionProvider(url),
  };
}

/** Provider names are brands and stay as they are in every language. */
export const PROVIDER_NAMES: Record<Exclude<LiveSessionProvider, "other">, string> = {
  zoom: "Zoom",
  meet: "Google Meet",
  teams: "Microsoft Teams",
  webex: "Webex",
};

/** `20270112T150000Z`, the UTC form calendars take. */
function calendarTime(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

export type CalendarEvent = {
  title: string;
  start: Date;
  end: Date;
  details: string;
  /** Where to join, or the lesson page when the reader has no link. */
  location: string;
};

export function googleCalendarUrl(event: CalendarEvent): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${calendarTime(event.start)}/${calendarTime(event.end)}`,
    details: event.details,
    location: event.location,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** Escapes a TEXT value (RFC 5545, section 3.3.11). */
function icsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Folds a content line at 75 octets (RFC 5545, section 3.1). */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  for (const char of line) {
    const limit = parts.length === 0 ? 75 : 74;
    if (encoder.encode(current + char).length > limit) {
      parts.push(current);
      current = char;
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/** An .ics file for Apple Calendar, Outlook and others. */
export function icsFile(event: CalendarEvent & { uid: string; now: Date }): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CourseLit//Live session//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${icsText(event.uid)}`,
    `DTSTAMP:${calendarTime(event.now)}`,
    `DTSTART:${calendarTime(event.start)}`,
    `DTEND:${calendarTime(event.end)}`,
    `SUMMARY:${icsText(event.title)}`,
    `DESCRIPTION:${icsText(event.details)}`,
    `LOCATION:${icsText(event.location)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** A file name for the .ics download, from the session title. */
export function icsFileName(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "live-session"}.ics`;
}

/**
 * "in 3 days", "in 2 hours", "in 5 minutes" in the learner's language. The
 * unit is the largest whole one, so a session 26 hours away is "tomorrow".
 */
export function relativeStart(start: Date, now: Date, locale: string): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const minutes = Math.max(1, Math.round((start.getTime() - now.getTime()) / 60_000));
  if (minutes < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return format.format(hours, "hour");
  return format.format(Math.round(hours / 24), "day");
}

/** "Tuesday, January 12, 2027, 9:00 AM – 10:30 AM CST" in the learner's own time zone. */
export function sessionTimeRange(
  start: Date,
  end: Date,
  locale: string,
  timeZone?: string,
): string {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone,
  });
  return format.formatRange(start, end);
}
