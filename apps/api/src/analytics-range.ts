/**
 * The reporting periods shared by the school overview and product analytics,
 * matching main: today, the last 7/30/90 days, the last year, or everything
 * since the school was created.
 */
export type AnalyticsRange = "1d" | "7d" | "30d" | "90d" | "1y" | "lifetime";

const DAY_MS = 86_400_000;

export type AnalyticsWindow = {
  /** First instant counted in the period. */
  currentStart: Date;
  /** First instant of the equal-length period before it, used for growth. */
  previousStart: Date;
  /** Daily points in the period's chart, starting at `currentStart`. */
  pointCount: number;
  /** The first instant after the period's last day. */
  end: Date;
  /** Each chart point's day, `YYYY-MM-DD` in the school's time zone. */
  pointDates: string[];
  /** The chart day an instant falls on, in the school's time zone. */
  dayOf: (value: Date) => string;
};

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** A usable IANA time zone, or UTC. */
function knownTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** The calendar day an instant falls on in a time zone, as `YYYY-MM-DD`. */
export function localDay(value: Date, timeZone: string): string {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormats.set(timeZone, format);
  }
  return format.format(value);
}

/** A `YYYY-MM-DD` day moved by whole calendar days. */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** How far a time zone is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  );
  const asUtc = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a `YYYY-MM-DD` day starts in a time zone. */
export function startOfLocalDay(day: string, timeZone: string): Date {
  const midnightUtc = Date.parse(`${day}T00:00:00.000Z`);
  let start = midnightUtc - zoneOffset(new Date(midnightUtc), timeZone);
  // Across a daylight-saving change the offset at the guess can differ.
  start = midnightUtc - zoneOffset(new Date(start), timeZone);
  return new Date(start);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/**
 * The period's days, counted in the school's time zone, so a sale just after
 * local midnight is charted on that day (#1082). Without a time zone, UTC.
 */
export function analyticsWindow(
  range: AnalyticsRange,
  now: Date,
  schoolCreatedAt: Date,
  schoolTimeZone?: string | null,
): AnalyticsWindow {
  const timeZone = knownTimeZone(schoolTimeZone);
  const today = localDay(now, timeZone);
  let currentDay: string;
  let previousDay: string;
  if (range === "lifetime") {
    // Nothing comes before a school's creation, so there is no earlier period.
    const created = localDay(schoolCreatedAt, timeZone);
    currentDay = created > today ? today : created;
    previousDay = currentDay;
  } else if (range === "1y") {
    currentDay = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
    previousDay = `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`;
    // February 29th has no match a year earlier.
    if (currentDay.endsWith("-02-29")) currentDay = addDays(currentDay.replace("-29", "-28"), 1);
    if (previousDay.endsWith("-02-29")) previousDay = addDays(previousDay.replace("-29", "-28"), 1);
  } else {
    const days = Number(range.slice(0, -1));
    currentDay = addDays(today, -(days - 1));
    previousDay = addDays(currentDay, -days);
  }
  const pointCount = daysBetween(currentDay, today) + 1;
  return {
    currentStart: startOfLocalDay(currentDay, timeZone),
    previousStart: startOfLocalDay(previousDay, timeZone),
    pointCount,
    end: startOfLocalDay(addDays(today, 1), timeZone),
    pointDates: Array.from({ length: pointCount }, (_, index) => addDays(currentDay, index)),
    dayOf: (value) => localDay(value, timeZone),
  };
}
