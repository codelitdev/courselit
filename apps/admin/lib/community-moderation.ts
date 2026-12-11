/** A moderation action staff take from the member list. */
export type ModerationAction = "ban" | "suspend" | "mute" | "remove_content";

/** What the member list knows about a member, for moderation. */
export type ModeratedMember = {
  status: string;
  role: "member" | "moderator" | "owner";
  bannedUntil?: string | null;
  muted?: boolean;
  mutedUntil?: string | null;
  subscriptionId?: string | null;
};

export type ModerationEvent = {
  id: string;
  action: "banned" | "suspended" | "unbanned" | "muted" | "unmuted" | "content_removed";
  reason: string | null;
  expiresAt: string | null;
  removedPosts: number;
  removedComments: number;
  actor: { kind: "admin" | "moderator"; name: string } | null;
  createdAt: string;
};

/** The longest suspension or timed mute, as the API allows. */
export const MAX_MODERATION_DAYS = 3_650;

/** The moderation actions the member list offers for a member. The owner gets none. */
export function moderationActionsFor(member: ModeratedMember): {
  ban: boolean;
  suspend: boolean;
  unban: boolean;
  mute: boolean;
  unmute: boolean;
  removeContent: boolean;
} {
  const owner = member.role === "owner";
  const banned = member.status === "banned";
  return {
    ban: !owner && !(banned && !member.bannedUntil),
    suspend: !owner && !banned,
    unban: !owner && banned,
    mute: !owner && !banned && !member.muted,
    unmute: !owner && Boolean(member.muted),
    removeContent: !owner,
  };
}

/** Parses the days field: a whole number of days in range, or null when it isn't one. */
export function parseModerationDays(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days >= 1 && days <= MAX_MODERATION_DAYS ? days : null;
}

/**
 * The body sent for an action, and which endpoint takes it. A suspension is a
 * ban with days; a mute's days are optional (empty: until unmuted).
 */
export function moderationRequest(
  action: ModerationAction,
  input: { days: string; reason: string; removeContent: boolean },
):
  | { ok: true; verb: "ban" | "mute" | "remove-content"; body: Record<string, unknown> }
  | { ok: false; error: string } {
  const reason = input.reason.trim() || undefined;
  if (action === "remove_content") {
    return { ok: true, verb: "remove-content", body: { reason } };
  }
  const daysGiven = input.days.trim() !== "";
  const days = daysGiven ? parseModerationDays(input.days) : null;
  if ((action === "suspend" || daysGiven) && days === null) {
    return {
      ok: false,
      error: `Enter a number of days from 1 to ${MAX_MODERATION_DAYS}.`,
    };
  }
  if (action === "mute") {
    return { ok: true, verb: "mute", body: { reason, ...(days ? { days } : {}) } };
  }
  return {
    ok: true,
    verb: "ban",
    body: {
      reason,
      ...(action === "suspend" ? { days } : {}),
      ...(input.removeContent ? { removeContent: true } : {}),
    },
  };
}

/** The dialog's title, explanation and button for an action on a member. */
export function moderationDialogCopy(
  action: ModerationAction,
  name: string,
): { title: string; description: string; confirm: string } {
  switch (action) {
    case "ban":
      return {
        title: `Ban ${name}?`,
        description:
          "They lose access to the community right away and can't join again, by invite, free join or checkout, with this account or email, until you unban them.",
        confirm: "Ban",
      };
    case "suspend":
      return {
        title: `Suspend ${name}?`,
        description:
          "They lose access to the community right away and get it back on their own when the suspension ends. Until then they can't join again with this account or email.",
        confirm: "Suspend",
      };
    case "mute":
      return {
        title: `Mute ${name}?`,
        description:
          "They can still read the community but can't post, comment or react until you unmute them, or until the days you set have passed.",
        confirm: "Mute",
      };
    default:
      return {
        title: `Remove all posts and comments by ${name}?`,
        description:
          "Every post and comment they wrote in this community is removed, along with the replies under their posts. They stay a member.",
        confirm: "Remove all",
      };
  }
}

/**
 * Moderation never stops billing. When the member has a subscription, the
 * dialog says it keeps renewing and where to stop it; otherwise null.
 */
export function billingContinuesWarning(
  member: Pick<ModeratedMember, "subscriptionId">,
  action: ModerationAction,
): string | null {
  if (!member.subscriptionId || action === "remove_content") return null;
  return "This member has a subscription, and it keeps renewing: banning, suspending or muting never stops billing. To stop it, cancel the subscription with your payment provider.";
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line of a member's moderation history, without who and when. */
export function moderationEventText(
  event: ModerationEvent,
  formatDate: (iso: string) => string,
): string {
  const removed =
    event.removedPosts || event.removedComments
      ? ` and removed ${plural(event.removedPosts, "post", "posts")} and ${plural(
          event.removedComments,
          "comment",
          "comments",
        )}`
      : "";
  switch (event.action) {
    case "banned":
      return `Banned${removed}`;
    case "suspended":
      return `Suspended until ${event.expiresAt ? formatDate(event.expiresAt) : "further notice"}${removed}`;
    case "unbanned":
      return "Ban lifted";
    case "muted":
      return event.expiresAt ? `Muted until ${formatDate(event.expiresAt)}` : "Muted";
    case "unmuted":
      return "Unmuted";
    default:
      return `Removed ${plural(event.removedPosts, "post", "posts")} and ${plural(
        event.removedComments,
        "comment",
        "comments",
      )}`;
  }
}

/** "Banned", "Suspended until …" or null, for the member list's status column. */
export function restrictionLabel(
  member: ModeratedMember,
  formatDate: (iso: string) => string,
): string | null {
  if (member.status !== "banned") return null;
  return member.bannedUntil
    ? `Suspended until ${formatDate(member.bannedUntil)}`
    : "Banned";
}

/** "Muted" or "Muted until …", or null when the member isn't muted. */
export function mutedLabel(
  member: ModeratedMember,
  formatDate: (iso: string) => string,
): string | null {
  if (!member.muted) return null;
  return member.mutedUntil ? `Muted until ${formatDate(member.mutedUntil)}` : "Muted";
}

/**
 * The "turn comments off/on" action a report offers: only for a reported post
 * that still exists. `lock` is the value to send as `commentsLocked`.
 */
export function commentsLockAction(report: {
  contentType: "post" | "comment" | "reply" | "message";
  content: { id: string; commentsLocked?: boolean } | null;
}): { postId: string; lock: boolean; label: string; notice: string } | null {
  if (report.contentType !== "post" || !report.content) return null;
  const lock = !report.content.commentsLocked;
  return {
    postId: report.content.id,
    lock,
    label: lock ? "Turn off comments" : "Turn on comments",
    notice: lock ? "Comments are turned off." : "Comments are turned on.",
  };
}
