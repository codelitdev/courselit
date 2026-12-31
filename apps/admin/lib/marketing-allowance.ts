import type { LimitUsage } from "@/components/settings/usage-meters";

/** Past this share, a send of unknown size gets told what is left. */
const NEARLY_USED = 0.8;

const NOT_INCLUDED = "Your school's plan doesn't include marketing email";

/** The day the monthly allowance starts over, e.g. "January 1". */
function resetDay(usage: LimitUsage): string {
  return usage.resetsAt
    ? new Date(usage.resetsAt).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      })
    : "the start of next month";
}

const emails = (count: number) =>
  `${count.toLocaleString("en-US")} marketing ${count === 1 ? "email" : "emails"}`;

/**
 * What to say before a broadcast goes out that this month's marketing email
 * won't cover: it starts, but whatever is over the allowance waits. Null when
 * it fits, or when the usage isn't known.
 */
export function broadcastAllowanceWarning(
  usage: LimitUsage | null,
  /** Null `recipients` when they aren't counted; `sendAt` for a scheduled one. */
  { recipients, sendAt }: { recipients: number | null; sendAt?: number | null },
): string | null {
  if (!usage || usage.allowed === null) return null;
  if (usage.allowed === 0) {
    return `${NOT_INCLUDED}, so this broadcast won't be delivered until you choose one that does.`;
  }
  if (usage.used === null) return null;
  if (sendAt && usage.resetsAt && sendAt >= Date.parse(usage.resetsAt)) return null;
  const left = Math.max(0, usage.allowed - usage.used);
  if (left === 0) {
    return `Your school has used all of this month's marketing email. This broadcast will wait and go out from ${resetDay(usage)}.`;
  }
  if (recipients === null) {
    return usage.used / usage.allowed >= NEARLY_USED
      ? `Your school has ${emails(left)} left this month. Recipients past that get this broadcast from ${resetDay(usage)}.`
      : null;
  }
  if (recipients <= left) return null;
  return `Your school has ${emails(left)} left this month, and this broadcast has ${recipients.toLocaleString("en-US")} recipients. The rest get it from ${resetDay(usage)}.`;
}

/** Why a broadcast that is being sent has stopped, or null when it hasn't. */
export function broadcastWaitingNotice(usage: LimitUsage | null): string | null {
  if (!usage || usage.allowed === null) return null;
  if (usage.allowed === 0) {
    return `${NOT_INCLUDED}, so this broadcast is waiting. Choose a plan that does to send it.`;
  }
  if (usage.used === null || usage.used < usage.allowed) return null;
  return `Your school has used all of this month's marketing email. Recipients who haven't got this broadcast yet get it from ${resetDay(usage)}.`;
}
