/**
 * Scheduled events on the learner site: time text in the viewer's and the
 * event's time zones, what to show instead of the join link, and grouping by
 * day. No React, so it is unit-tested.
 */
import type { learnerEventSchema } from "@courselit/api-contract";
import type { z } from "zod";

export type LearnerEvent = z.infer<typeof learnerEventSchema>;

/** "Tue, 10 Mar, 15:00 – 16:30" in a time zone (the viewer's when omitted). */
export function eventTimeRange(
  startsAt: string | Date,
  endsAt: string | Date,
  locale: string,
  timeZone?: string,
): string {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  return format.formatRange(new Date(startsAt), new Date(endsAt));
}

/** The offset of a time zone at an instant, in minutes; null for an unknown zone. */
function offsetMinutes(at: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUtc = Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour") % 24,
      part("minute"),
    );
    return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return null;
  }
}

/**
 * Whether the event's own time zone is worth naming next to the viewer's
 * time: only when its clock differs from the viewer's at the start.
 */
export function showsEventTimeZone(
  startsAt: string | Date,
  eventTimeZone: string,
  viewerTimeZone: string | null,
): boolean {
  if (!viewerTimeZone || viewerTimeZone === eventTimeZone) return false;
  const at = new Date(startsAt);
  const event = offsetMinutes(at, eventTimeZone);
  const viewer = offsetMinutes(at, viewerTimeZone);
  return event === null || viewer === null || event !== viewer;
}

/**
 * What goes where the Join button would be:
 * - `join`: the link is here;
 * - `cancelled`: the event won't happen;
 * - `ended`: it's over;
 * - `opensLater`: the link appears 15 minutes before the start;
 * - `noLink`: it's on, but there's no link for this viewer (none set, or no access).
 */
export type EventJoinState = "join" | "cancelled" | "ended" | "opensLater" | "noLink";

export function eventJoinState(
  event: Pick<LearnerEvent, "status" | "joinUrl" | "joinOpensAt" | "endsAt">,
  now: Date,
): EventJoinState {
  if (event.status === "cancelled") return "cancelled";
  if (now.getTime() >= new Date(event.endsAt).getTime()) return "ended";
  if (event.joinUrl) return "join";
  if (now.getTime() < new Date(event.joinOpensAt).getTime()) return "opensLater";
  return "noLink";
}

/** The day key ("2026-03-10") of an instant in a time zone. */
function dayKey(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(at);
}

/**
 * Events grouped by the viewer's calendar day, keeping the list's order, each
 * group with its heading ("Tuesday, 10 March 2026").
 */
export function groupEventsByDay<T extends Pick<LearnerEvent, "startsAt">>(
  events: readonly T[],
  locale: string,
  timeZone?: string,
): Array<{ key: string; label: string; events: T[] }> {
  const groups: Array<{ key: string; label: string; events: T[] }> = [];
  const heading = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  });
  for (const event of events) {
    const at = new Date(event.startsAt);
    const key = dayKey(at, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.events.push(event);
    else groups.push({ key, label: heading.format(at), events: [event] });
  }
  return groups;
}

/** The download name of an event's calendar file: always ending in `.ics`. */
export function icsDownloadName(fileName: string | null | undefined): string {
  const name = (fileName ?? "").trim().replace(/[/\\]/g, "-");
  if (!name) return "event.ics";
  return name.toLowerCase().endsWith(".ics") ? name : `${name}.ics`;
}

/** The learner-site page of an event. */
export function eventHref(
  event: Pick<LearnerEvent, "id" | "audience">,
  where: "dashboard" | "public",
): string {
  const id = encodeURIComponent(event.id);
  return where === "public" && event.audience === "public"
    ? `/events/${id}`
    : `/dashboard/events/${id}`;
}
