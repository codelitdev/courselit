import { browserTimeZone } from "./events";

export const BROADCAST_SCHEDULE_PAST_ERROR = "Choose a date and time in the future.";

/**
 * The send time a schedule dialog's `datetime-local` value stands for, read
 * in the browser's time zone, or why it can't be used. Checked in the dialog
 * so the error shows next to the field (#1175).
 */
export function parseBroadcastScheduleTime(
  value: string,
  now = Date.now(),
): { ok: true; sendAt: number } | { ok: false; error: string } {
  const sendAt = value ? new Date(value).getTime() : Number.NaN;
  if (Number.isNaN(sendAt) || sendAt <= now) {
    return { ok: false, error: BROADCAST_SCHEDULE_PAST_ERROR };
  }
  return { ok: true, sendAt };
}

/** Which time zone the schedule picker uses: the browser's (#1175). */
export function broadcastScheduleTimeZoneNote(zone = browserTimeZone()): string {
  return `Time zone: ${zone} (this browser's).`;
}
