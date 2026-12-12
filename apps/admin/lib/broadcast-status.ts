type BroadcastSchedule = {
  status?: unknown;
  report?: { broadcast?: { lockedAt?: unknown; sentAt?: unknown } };
  emails?: Array<{ delayInMillis?: unknown }>;
};

function toEpochMillis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;

  const numericValue = Number(value);
  if (Number.isFinite(numericValue)) return numericValue;

  const parsedValue = Date.parse(value);
  return Number.isFinite(parsedValue) ? parsedValue : null;
}

export function getBroadcastSentAt(
  broadcast: BroadcastSchedule | null | undefined,
): Date | null {
  const sentAt = toEpochMillis(broadcast?.report?.broadcast?.sentAt);
  return sentAt === null ? null : new Date(sentAt);
}

export function getFutureBroadcastDeliveryDate(
  broadcast: BroadcastSchedule | null | undefined,
  now = Date.now(),
): Date | null {
  const delay = toEpochMillis(broadcast?.emails?.[0]?.delayInMillis);
  const lockedAt = broadcast?.report?.broadcast?.lockedAt;

  if (lockedAt) return null;
  return delay !== null && delay > now ? new Date(delay) : null;
}

export function isBroadcastScheduled(
  broadcast: BroadcastSchedule | null | undefined,
  now = Date.now(),
): boolean {
  return (
    String(broadcast?.status ?? "").toLowerCase() === "active" &&
    getFutureBroadcastDeliveryDate(broadcast, now) !== null
  );
}

/**
 * A broadcast the mail service is still sending: started, and not waiting
 * for a future time. Its page refreshes the status and numbers every
 * `BROADCAST_SENDING_REFRESH_MS` until it is sent (#1080).
 */
export function isBroadcastSending(
  broadcast: BroadcastSchedule | null | undefined,
  now = Date.now(),
): boolean {
  return (
    String(broadcast?.status ?? "").toLowerCase() === "active" &&
    !isBroadcastScheduled(broadcast, now)
  );
}

export const BROADCAST_SENDING_REFRESH_MS = 15_000;

/**
 * The delivery time "Send now" saves. The mail service sends a broadcast
 * whose time is 0 (or past) at once, by its own clock. The browser's
 * `Date.now()` would be ahead of the server whenever the computer's clock
 * is, which held the send back until then and logged it as scheduled (#1162).
 */
export const BROADCAST_SEND_NOW_AT = 0;

export type BroadcastDelivery =
  /** It went out at `at`. */
  | { kind: "sent"; at: Date }
  /** It is scheduled to go out at `at`. */
  | { kind: "scheduled"; at: Date }
  /** A draft with a delivery time saved but not scheduled yet. */
  | { kind: "saved"; at: Date }
  | { kind: "none" };

/** When a broadcast went out, or is set to, for the broadcasts list. */
export function getBroadcastDelivery(
  broadcast: BroadcastSchedule | null | undefined,
  now = Date.now(),
): BroadcastDelivery {
  const sentAt = getBroadcastSentAt(broadcast);
  if (sentAt) return { kind: "sent", at: sentAt };
  const deliveryDate = getFutureBroadcastDeliveryDate(broadcast, now);
  if (!deliveryDate) return { kind: "none" };
  return isBroadcastScheduled(broadcast, now)
    ? { kind: "scheduled", at: deliveryDate }
    : { kind: "saved", at: deliveryDate };
}
