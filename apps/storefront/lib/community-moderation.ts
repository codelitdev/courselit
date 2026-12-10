/**
 * Community moderation as the storefront sees it: what a moderator can do to
 * a member from a post or comment, and what a moderated learner is told.
 */

/** Longest suspension or timed mute, in days (the API's limit too). */
export const MAX_MODERATION_DAYS = 3650;

export type LearnerModerationChoice =
  | "mute"
  | "suspend"
  | "ban"
  | "removeContent"
  | "unmute"
  | "unban";

export const LEARNER_MODERATION_CHOICES: readonly LearnerModerationChoice[] = [
  "mute",
  "suspend",
  "ban",
  "removeContent",
  "unmute",
  "unban",
];

/** Whether the choice takes a number of days, and whether it must have one. */
export function moderationDaysField(
  choice: LearnerModerationChoice,
): "required" | "optional" | null {
  if (choice === "suspend") return "required";
  if (choice === "mute") return "optional";
  return null;
}

/**
 * Whole days from 1 to {@link MAX_MODERATION_DAYS}, or null for an empty box.
 * Anything else is "invalid".
 */
export function parseModerationDays(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const days = Number(trimmed);
  return days >= 1 && days <= MAX_MODERATION_DAYS ? days : "invalid";
}

export type LearnerModerationBody = {
  action: "ban" | "unban" | "mute" | "unmute" | "remove_content";
  days?: number;
  reason?: string | null;
  removeContent?: boolean;
};

/**
 * The body for `POST /v1/learner/communities/:id/members/:memberId/moderation`,
 * or the reason the form can't be sent yet.
 */
export function learnerModerationBody(input: {
  choice: LearnerModerationChoice;
  days: string;
  reason: string;
  removeContent: boolean;
}): { ok: true; body: LearnerModerationBody } | { ok: false; error: "daysInvalid" } {
  const reason = input.reason.trim() || null;
  const field = moderationDaysField(input.choice);
  let days: number | null = null;
  if (field) {
    const parsed = parseModerationDays(input.days);
    if (parsed === "invalid" || (parsed === null && field === "required")) {
      return { ok: false, error: "daysInvalid" };
    }
    days = parsed;
  }
  switch (input.choice) {
    case "ban":
    case "suspend":
      return {
        ok: true,
        body: {
          action: "ban",
          ...(days ? { days } : {}),
          reason,
          ...(input.removeContent ? { removeContent: true } : {}),
        },
      };
    case "mute":
      return { ok: true, body: { action: "mute", ...(days ? { days } : {}), reason } };
    case "removeContent":
      return { ok: true, body: { action: "remove_content", reason } };
    case "unmute":
      return { ok: true, body: { action: "unmute", reason } };
    case "unban":
      return { ok: true, body: { action: "unban", reason } };
  }
}

export type ViewerCommunityMembership = {
  status?: string | null;
  bannedUntil?: string | null;
  muted?: boolean | null;
  mutedUntil?: string | null;
} | null | undefined;

/**
 * What a moderated learner is told about their own membership: banned for
 * good, suspended until a date, or muted (for good or until a date).
 */
export type CommunityRestriction =
  | { kind: "banned" }
  | { kind: "suspended"; until: string }
  | { kind: "muted"; until: string | null }
  | null;

export function communityRestriction(
  membership: ViewerCommunityMembership,
  now: Date = new Date(),
): CommunityRestriction {
  if (!membership) return null;
  if (membership.status === "banned") {
    const until = membership.bannedUntil ?? null;
    if (!until) return { kind: "banned" };
    // A suspension that ran out is lifted on the next request; don't scare
    // the learner with a date in the past meanwhile.
    return new Date(until) > now ? { kind: "suspended", until } : null;
  }
  if (membership.muted) {
    const until = membership.mutedUntil ?? null;
    if (until && new Date(until) <= now) return null;
    return { kind: "muted", until };
  }
  return null;
}

/**
 * What sits under a post's comments: the restriction notice for a muted
 * learner, a "comments are turned off" notice when a moderator locked the
 * post, or the composer. Whoever may turn comments off (a community moderator
 * or a team member who moderates) still gets the composer on a locked post,
 * with a note that members can't comment ("lockedModerator"). Replies follow
 * the same rule.
 */
export type CommentComposerState = "muted" | "locked" | "lockedModerator" | "open";

export function commentComposerState(input: {
  muted: boolean;
  commentsLocked: boolean | null | undefined;
  canModerate?: boolean | null;
}): CommentComposerState {
  if (input.muted) return "muted";
  if (input.commentsLocked) return input.canModerate ? "lockedModerator" : "locked";
  return "open";
}

/** Whether the viewer may write a comment or reply in this state. */
export function composerAcceptsComments(state: CommentComposerState): boolean {
  return state === "open" || state === "lockedModerator";
}
