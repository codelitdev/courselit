/**
 * The Live session block of a lesson page: a scheduled video call held on
 * Zoom, Google Meet, Teams or any other service. CourseLit hosts no calls;
 * the block holds when the call is and where to join it. Server-safe: no
 * React. The admin editor and the storefront add their own UI.
 *
 * Attributes: `startsAt` (an ISO 8601 UTC time), `duration` (minutes) and
 * `url` (the https meeting link).
 *
 * Markdown form:
 *
 * ```md
 * <LiveSession startsAt="2027-01-12T15:00:00.000Z" duration={90} url="https://zoom.us/j/123" />
 * ```
 */
import type { BlockSchema } from "@frontlit/text-editor/blocks";

export const LIVE_SESSION_DURATION = { min: 5, max: 24 * 60, default: 60 } as const;
export const LIVE_SESSION_URL_MAX = 2048;
/** Learners can join this long before the start. */
export const LIVE_SESSION_JOIN_EARLY_MS = 15 * 60 * 1000;

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?Z$/;

/** The start as a Date, or null when it isn't a valid ISO 8601 UTC time. */
export function liveSessionStart(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parts = ISO_UTC.exec(value);
  if (!parts) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  // Date rolls an impossible day or time (February 30, 24:00) over into the
  // next one; refuse it rather than keep the session at a time nobody chose.
  const [year, month, day, hour, minute, second = 0] = parts
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part)));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
    ? date
    : null;
}

/** An https meeting link, or null. */
export function liveSessionUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !value || value.length > LIVE_SESSION_URL_MAX) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export type LiveSessionProvider = "zoom" | "meet" | "teams" | "webex" | "other";

const PROVIDER_HOSTS: [LiveSessionProvider, RegExp][] = [
  ["zoom", /(^|\.)zoom\.(us|com)$/],
  ["meet", /^meet\.google\.com$/],
  ["teams", /(^|\.)teams\.(microsoft|live)\.com$/],
  ["webex", /(^|\.)webex\.com$/],
];

/** Which service the link points to, for its label and icon only. */
export function liveSessionProvider(url: unknown): LiveSessionProvider {
  const parsed = liveSessionUrl(url);
  if (!parsed) return "other";
  const host = parsed.hostname.toLowerCase();
  return PROVIDER_HOSTS.find(([, pattern]) => pattern.test(host))?.[0] ?? "other";
}

export type LiveSessionPhase = "upcoming" | "open" | "ended";

/**
 * Where a session stands at `now`: `open` from 15 minutes before the start
 * until its end, when the Join button shows.
 */
export function liveSessionPhase(
  startsAt: Date,
  durationMinutes: number,
  now: Date,
): LiveSessionPhase {
  const start = startsAt.getTime();
  const end = start + durationMinutes * 60_000;
  if (now.getTime() >= end) return "ended";
  if (now.getTime() >= start - LIVE_SESSION_JOIN_EARLY_MS) return "open";
  return "upcoming";
}

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "";

export const liveSessionBlock: BlockSchema = {
  name: "liveSession",
  tag: "LiveSession",
  group: "block",
  attrs: {
    startsAt: {
      default: null,
      type: "string",
      requiredToPublish: true,
      validate: (value) =>
        isEmpty(value) ||
        liveSessionStart(value) !== null ||
        "startsAt is an ISO 8601 time in UTC, e.g. 2027-01-12T15:00:00Z.",
      description: "When the session starts: an ISO 8601 time in UTC.",
    },
    duration: {
      default: LIVE_SESSION_DURATION.default,
      type: "number",
      validate: (value) =>
        (typeof value === "number" &&
          Number.isInteger(value) &&
          value >= LIVE_SESSION_DURATION.min &&
          value <= LIVE_SESSION_DURATION.max) ||
        `duration is a whole number of minutes from ${LIVE_SESSION_DURATION.min} to ${LIVE_SESSION_DURATION.max}.`,
      description: `Length in minutes, ${LIVE_SESSION_DURATION.min}–${LIVE_SESSION_DURATION.max}. Defaults to ${LIVE_SESSION_DURATION.default}.`,
    },
    url: {
      default: null,
      type: "string",
      url: "link",
      requiredToPublish: true,
      validate: (value) =>
        isEmpty(value) ||
        liveSessionUrl(value) !== null ||
        "url is an https meeting link (Zoom, Google Meet, Teams or similar).",
      description:
        "The https link learners use to join (Zoom, Google Meet, Teams or similar). Only enrolled learners see it.",
    },
  },
  normalize: (node) => {
    const attrs = (node.attrs ?? {}) as Record<string, unknown>;
    const start = liveSessionStart(attrs.startsAt);
    return {
      ...node,
      attrs: {
        startsAt: start ? start.toISOString() : null,
        duration:
          typeof attrs.duration === "number"
            ? attrs.duration
            : LIVE_SESSION_DURATION.default,
        url: typeof attrs.url === "string" && attrs.url ? attrs.url : null,
      },
    };
  },
  docs: {
    summary:
      "A scheduled live video call on Zoom, Google Meet, Teams or another service. Learners see the time in their own time zone, can add it to their calendar and get a Join button from 15 minutes before the start until it ends. A lesson may hold several.",
    example:
      '<LiveSession startsAt="2027-01-12T15:00:00Z" duration={90} url="https://zoom.us/j/1234567890" />',
  },
};
