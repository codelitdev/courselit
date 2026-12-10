/**
 * The school's time zone: an IANA zone name ("Europe/Berlin"), the default
 * for anything the team schedules (events, scheduled posts). No React and no
 * database, so the admin and the API share it.
 */

/** UTC offsets ("+05:30") are not zones: they ignore daylight saving. */
const OFFSET_PATTERN = /^[+\-−]/;

/**
 * The runtime's canonical spelling of an IANA zone ("europe/berlin" becomes
 * "Europe/Berlin"), or null when it isn't one. Bare offsets are refused.
 */
export function canonicalTimeZone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || OFFSET_PATTERN.test(trimmed)) return null;
  try {
    const zone = new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).resolvedOptions()
      .timeZone;
    return zone && !OFFSET_PATTERN.test(zone) ? zone : null;
  } catch {
    return null;
  }
}

/** Whether `value` names an IANA time zone the runtime knows. */
export function isIanaTimeZone(value: string): boolean {
  return canonicalTimeZone(value) !== null;
}

/**
 * The zone a new schedule starts in: the school's when it has a usable one,
 * otherwise `fallback` (the viewer's own zone).
 */
export function defaultScheduleTimeZone(
  schoolTimeZone: string | null | undefined,
  fallback: string,
): string {
  return (schoolTimeZone && canonicalTimeZone(schoolTimeZone)) || fallback;
}
