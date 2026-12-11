/**
 * Scheduled events: the rules the API, the admin and the learner site share.
 * Times are stored and sent in UTC; an event's IANA time zone is what its
 * creator scheduled it in, shown next to the viewer's own time. No React and
 * no database, so all of it is unit-tested.
 */

export const EVENT_STATUSES = ["draft", "published", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Who may attend: anyone, the school's community members, or a product's learners. */
export const EVENT_AUDIENCES = ["public", "community", "product"] as const;
export type EventAudience = (typeof EVENT_AUDIENCES)[number];

/**
 * The audiences named by a list filter: one audience, or several separated by
 * commas (`community,public`), without repeats. Null when any part is not an
 * audience or nothing is named.
 */
export function parseEventAudiences(value: string): EventAudience[] | null {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const audiences: EventAudience[] = [];
  for (const part of parts) {
    if (!(EVENT_AUDIENCES as readonly string[]).includes(part)) return null;
    if (!audiences.includes(part as EventAudience))
      audiences.push(part as EventAudience);
  }
  return audiences;
}

export const EVENT_RSVP_RESPONSES = ["going", "not_going"] as const;
export type EventRsvpResponse = (typeof EVENT_RSVP_RESPONSES)[number];

export const EVENT_TITLE_MAX_LENGTH = 200;
export const EVENT_DESCRIPTION_MAX_LENGTH = 20_000;
export const EVENT_URL_MAX_LENGTH = 2_000;
/** The longest an event may run: a multi-day workshop, not a standing room. */
export const EVENT_MAX_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

/** The join link is given out this long before the start, and until the end. */
export const EVENT_JOIN_WINDOW_MINUTES = 15;
export const EVENT_JOIN_WINDOW_MS = EVENT_JOIN_WINDOW_MINUTES * 60 * 1000;

/** The reminder emails attendees get, and how long before the start each goes out. */
export const EVENT_REMINDERS = [
  { kind: "24h", beforeMs: 24 * 60 * 60 * 1000 },
  { kind: "1h", beforeMs: 60 * 60 * 1000 },
] as const;
export type EventReminderKind = (typeof EVENT_REMINDERS)[number]["kind"];

/** Whether the runtime knows this IANA time zone ("Europe/Berlin", "UTC"). */
export function isValidTimeZone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** When the join link appears for an event. */
export function eventJoinOpensAt(startsAt: Date): Date {
  return new Date(startsAt.getTime() - EVENT_JOIN_WINDOW_MS);
}

/**
 * Whether the join link may be shown now: from 15 minutes before the start
 * until the end. Callers also check the viewer has access and the event is
 * published.
 */
export function isEventJoinWindowOpen(
  now: Date,
  startsAt: Date,
  endsAt: Date,
): boolean {
  const at = now.getTime();
  return at >= eventJoinOpensAt(startsAt).getTime() && at < endsAt.getTime();
}

/**
 * Which reminder is due for one attendee now, if any. A reminder goes out once
 * its time before the start has come, and only to people who said they were
 * going before then: someone who RSVPs 30 minutes ahead needs no "starts in an
 * hour" email. Once the hour-before reminder is due, the day-before one is
 * skipped rather than sent late.
 */
export function dueEventReminder(input: {
  now: Date;
  startsAt: Date;
  goingSince: Date | null;
  sent: Readonly<Record<EventReminderKind, Date | null>>;
}): EventReminderKind | null {
  const now = input.now.getTime();
  const start = input.startsAt.getTime();
  if (!input.goingSince || now >= start) return null;
  // Latest reminder first: the one closest to the start wins.
  for (const reminder of [...EVENT_REMINDERS].sort((a, b) => a.beforeMs - b.beforeMs)) {
    const sendAt = start - reminder.beforeMs;
    if (now < sendAt) continue;
    if (input.sent[reminder.kind]) return null;
    return input.goingSince.getTime() <= sendAt ? reminder.kind : null;
  }
  return null;
}

/** The time zone's offset from UTC at an instant, in milliseconds. */
export function timeZoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour") % 24,
    part("minute"),
    part("second"),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * The UTC instant of a wall-clock time ("2026-03-10T15:00") in a time zone.
 * A time a daylight-saving change skips is moved forward by the gap, as
 * calendar apps do. Returns null for a malformed time or unknown zone.
 */
export function zonedWallTimeToUtc(wallTime: string, timeZone: string): Date | null {
  const match = WALL_TIME.exec(wallTime);
  if (!match || !isValidTimeZone(timeZone)) return null;
  const [, y, mo, d, h, mi] = match.map(Number) as number[];
  const guess = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  const check = new Date(guess);
  if (
    check.getUTCMonth() !== mo! - 1 ||
    check.getUTCDate() !== d! ||
    h! > 23 ||
    mi! > 59
  ) {
    return null;
  }
  const first = timeZoneOffsetMs(new Date(guess), timeZone);
  let utc = guess - first;
  const second = timeZoneOffsetMs(new Date(utc), timeZone);
  if (second !== first) utc = guess - second;
  return new Date(utc);
}

/** The wall-clock time ("2026-03-10T15:00") of a UTC instant in a time zone. */
export function utcToZonedWallTime(at: Date, timeZone: string): string {
  const local = new Date(at.getTime() + timeZoneOffsetMs(at, timeZone));
  return local.toISOString().slice(0, 16);
}

/**
 * An event's time for one reader: in the given time zone (the viewer's, or
 * the event's in an email), in their language, with the zone named.
 */
export function formatEventTime(
  at: Date,
  options: { timeZone: string; locale?: string },
): string {
  return new Intl.DateTimeFormat(options.locale ?? "en", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: options.timeZone,
    timeZoneName: "short",
  }).format(at);
}

type RichTextNode = { type?: string; text?: string; content?: RichTextNode[] };

const BLOCK_NODES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "listItem",
  "codeBlock",
  "horizontalRule",
]);

/**
 * Plain text of a description, which is a rich-text document (JSON) or plain
 * text: for calendar files and links, which cannot carry formatting.
 */
export function eventDescriptionText(description: string, maxLength = 1_000): string {
  let text = description;
  try {
    const parsed: unknown = JSON.parse(description);
    if (parsed && typeof parsed === "object") {
      const blocks: string[] = [];
      let current = "";
      const visit = (node: RichTextNode) => {
        if (node.type === "text" && typeof node.text === "string") current += node.text;
        if (node.type === "hardBreak") current += "\n";
        for (const child of node.content ?? []) visit(child);
        if (node.type && BLOCK_NODES.has(node.type) && current.trim()) {
          blocks.push(current.trim());
          current = "";
        }
      };
      visit(parsed as RichTextNode);
      if (current.trim()) blocks.push(current.trim());
      text = blocks.join("\n\n");
    }
  } catch {
    // Plain text.
  }
  text = text.trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

/** `20260310T150000Z`: the UTC form calendars take. */
export function calendarUtcStamp(at: Date): string {
  return at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Folds a content line at 75 octets, never inside a UTF-8 character (RFC 5545 3.1). */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = out.length === 0 ? 75 : 74;
    if (size + bytes > limit) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  out.push(current);
  return out.join("\r\n ");
}

export type EventCalendarInput = {
  /** The event's public id. */
  id: string;
  title: string;
  /** Plain text (see `eventDescriptionText`). */
  description: string;
  startsAt: Date;
  endsAt: Date;
  status: "published" | "cancelled";
  /** Where the event page is: the join link only appears there, near the start. */
  url: string;
  /** The school's host, which makes the UID unique across schools. */
  host: string;
  /** When the file was made (DTSTAMP). */
  now: Date;
  /** Bumped when the event changes, so calendars replace their copy. */
  sequence?: number;
};

/** An `.ics` file (RFC 5545) with the one event, in UTC. */
export function buildEventIcs(input: EventCalendarInput): string {
  const description = [input.description, input.url].filter(Boolean).join("\n\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CourseLit//Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.id}@${input.host}`,
    `DTSTAMP:${calendarUtcStamp(input.now)}`,
    `DTSTART:${calendarUtcStamp(input.startsAt)}`,
    `DTEND:${calendarUtcStamp(input.endsAt)}`,
    `SEQUENCE:${input.sequence ?? 0}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `URL:${input.url}`,
    `LOCATION:${escapeIcsText(input.url)}`,
    `STATUS:${input.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/** The file name for an event's `.ics` download: its title, made safe. */
export function eventIcsFileName(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60);
  return `${base || "event"}.ics`;
}

/** A link that opens Google Calendar with the event filled in. */
export function googleCalendarUrl(input: {
  title: string;
  description: string;
  startsAt: Date;
  endsAt: Date;
  url: string;
}): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title,
    dates: `${calendarUtcStamp(input.startsAt)}/${calendarUtcStamp(input.endsAt)}`,
    details: [input.description, input.url].filter(Boolean).join("\n\n"),
    location: input.url,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
