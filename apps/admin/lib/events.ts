import {
  EVENT_TITLE_MAX_LENGTH,
  type EventAudience,
  type EventRsvpResponse,
  type EventStatus,
  formatEventTime,
  isValidTimeZone,
  utcToZonedWallTime,
  zonedWallTimeToUtc,
} from "@courselit/api-contract/events";
import { defaultScheduleTimeZone } from "@courselit/api-contract/time-zones";

/** An event as `GET /v1/events/:eventId` returns it. */
export type AdminEvent = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  joinUrl: string | null;
  recordingUrl: string | null;
  status: EventStatus;
  audience: EventAudience;
  productId: string | null;
  communityPlanIds: string[];
  rsvpCounts: { going: number; notGoing: number };
  publishedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type EventRsvp = {
  contactId: string;
  name: string;
  email: string;
  response: EventRsvpResponse;
  respondedAt: string;
};

/** The event form: times are wall-clock ("2026-03-10T15:00") in `timeZone`. */
export type EventForm = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  joinUrl: string;
  recordingUrl: string;
  audience: EventAudience;
  productId: string;
  communityPlanIds: string[];
};

export type EventBody = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  joinUrl: string | null;
  recordingUrl: string | null;
  audience: EventAudience;
  productId: string | null;
  communityPlanIds: string[];
};

export const EVENT_AUDIENCE_LABELS: Record<EventAudience, string> = {
  public: "Anyone",
  community: "Community members",
  product: "Learners of a product",
};

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  draft: "Draft",
  published: "Published",
  cancelled: "Cancelled",
};

/** The browser's own time zone, or UTC when it can't tell. */
export function browserTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isValidTimeZone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * The zone new events and scheduled posts start in: the school's time zone
 * (General settings), else the browser's. Each item can still pick another.
 */
export function scheduleTimeZone(
  schoolTimeZone: string | null | undefined,
  browserZone = browserTimeZone(),
): string {
  return defaultScheduleTimeZone(schoolTimeZone, browserZone);
}

/** Every IANA time zone the browser knows, always including `current`. */
export function timeZoneOptions(current: string): string[] {
  let zones: string[] = [];
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    zones = intl.supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  const all = new Set(zones.length > 0 ? zones : ["UTC"]);
  if (current) all.add(current);
  all.add("UTC");
  return [...all].sort((a, b) => a.localeCompare(b));
}

/** A new event: tomorrow at 17:00 for an hour, in the admin's zone. */
export function emptyEventForm(timeZone: string, now = new Date()): EventForm {
  const tomorrow = utcToZonedWallTime(new Date(now.getTime() + 24 * 60 * 60 * 1000), timeZone);
  const day = tomorrow.slice(0, 10);
  return {
    title: "",
    description: "",
    startsAt: `${day}T17:00`,
    endsAt: `${day}T18:00`,
    timeZone,
    joinUrl: "",
    recordingUrl: "",
    audience: "public",
    productId: "",
    communityPlanIds: [],
  };
}

export function eventToForm(event: AdminEvent): EventForm {
  return {
    title: event.title,
    description: event.description,
    startsAt: utcToZonedWallTime(new Date(event.startsAt), event.timeZone),
    endsAt: utcToZonedWallTime(new Date(event.endsAt), event.timeZone),
    timeZone: event.timeZone,
    joinUrl: event.joinUrl ?? "",
    recordingUrl: event.recordingUrl ?? "",
    audience: event.audience,
    productId: event.productId ?? "",
    communityPlanIds: [...event.communityPlanIds],
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Checks the form and turns it into the body `POST /v1/events` and
 * `PATCH /v1/events/:eventId` accept: wall-clock times become UTC instants
 * in the chosen time zone.
 */
export function eventFormToBody(
  form: EventForm,
): { ok: true; body: EventBody } | { ok: false; error: string } {
  const title = form.title.trim();
  if (!title) return { ok: false, error: "Give the event a title." };
  if (title.length > EVENT_TITLE_MAX_LENGTH) {
    return { ok: false, error: `Keep the title under ${EVENT_TITLE_MAX_LENGTH} characters.` };
  }
  if (!isValidTimeZone(form.timeZone)) return { ok: false, error: "Pick a time zone." };
  const startsAt = zonedWallTimeToUtc(form.startsAt, form.timeZone);
  const endsAt = zonedWallTimeToUtc(form.endsAt, form.timeZone);
  if (!startsAt) return { ok: false, error: "Enter when the event starts." };
  if (!endsAt) return { ok: false, error: "Enter when the event ends." };
  if (endsAt.getTime() <= startsAt.getTime()) {
    return { ok: false, error: EVENT_REASON_MESSAGES.ends_before_start };
  }
  const joinUrl = form.joinUrl.trim();
  const recordingUrl = form.recordingUrl.trim();
  if (joinUrl && !isHttpUrl(joinUrl)) {
    return { ok: false, error: "Enter the join link as a full address, starting with https://." };
  }
  if (recordingUrl && !isHttpUrl(recordingUrl)) {
    return {
      ok: false,
      error: "Enter the recording link as a full address, starting with https://.",
    };
  }
  if (form.audience === "product" && !form.productId) {
    return { ok: false, error: EVENT_REASON_MESSAGES.product_required };
  }
  return {
    ok: true,
    body: {
      title,
      description: form.description,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      timeZone: form.timeZone,
      joinUrl: joinUrl || null,
      recordingUrl: recordingUrl || null,
      audience: form.audience,
      productId: form.audience === "product" ? form.productId : null,
      communityPlanIds: form.audience === "community" ? form.communityPlanIds : [],
    },
  };
}

const EVENT_REASON_MESSAGES: Record<string, string> = {
  ends_before_start: "The event must end after it starts.",
  too_long: "An event can last at most 14 days.",
  invalid_time: "Enter a valid start and end time.",
  product_required: "Pick the product whose learners can attend.",
  invalid_product: "That product no longer exists. Pick another one.",
  community_required: "Set up your community before creating events for its members.",
  invalid_community_plan: "One of the chosen community plans no longer exists.",
  event_cancelled: "This event is cancelled and can't be changed that way.",
  event_not_published: "Only a published event can be cancelled.",
  event_not_draft: "This event is already published.",
  event_ended: "This event has already ended.",
};

/** What to point out before an event is published; empty when all is well. */
export function eventPublishWarnings(
  event: Pick<AdminEvent, "endsAt" | "joinUrl">,
  now: Date = new Date(),
): string[] {
  if (new Date(event.endsAt) <= now) return ["This event has already ended."];
  return event.joinUrl
    ? []
    : ["It has no join link yet, so people won't see how to join online."];
}

/** Readable text for a failed /v1/events request. */
export function eventErrorMessage(
  result: { status?: number; body?: unknown },
  fallback = "The request could not be completed.",
): string {
  if (result.status === 403) return "You don't have permission to manage this event.";
  if (result.status === 404) return "This event no longer exists.";
  const body = (result.body ?? null) as {
    message?: string;
    details?: { reason?: string };
  } | null;
  const reason = body?.details?.reason;
  if (reason && EVENT_REASON_MESSAGES[reason]) return EVENT_REASON_MESSAGES[reason];
  return body?.message || fallback;
}

/**
 * "Tue, Mar 10, 3:00 PM" in the admin's zone, and the event's own time when
 * its zone differs ("9:00 AM in America/New_York").
 */
export function eventTimeSummary(
  event: Pick<AdminEvent, "startsAt" | "endsAt" | "timeZone">,
  viewerTimeZone: string,
  locale = "en",
): { local: string; eventZone: string | null } {
  const start = new Date(event.startsAt);
  const end = new Date(event.endsAt);
  const local = `${formatEventTime(start, { timeZone: viewerTimeZone, locale })} – ${new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: viewerTimeZone, timeZoneName: "short" }).format(end)}`;
  if (
    viewerTimeZone === event.timeZone ||
    formatEventTime(start, { timeZone: viewerTimeZone, locale }) ===
      formatEventTime(start, { timeZone: event.timeZone, locale })
  ) {
    return { local, eventZone: null };
  }
  return {
    local,
    eventZone: `${formatEventTime(start, { timeZone: event.timeZone, locale })} (${event.timeZone})`,
  };
}

/** The list filter's query for `GET /v1/events`. */
export type EventListFilter = "upcoming" | "past" | "drafts";

export function eventListQuery(filter: EventListFilter): URLSearchParams {
  const query = new URLSearchParams({ limit: "50" });
  if (filter === "drafts") query.set("status", "draft");
  else query.set("when", filter);
  return query;
}
