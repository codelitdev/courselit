/**
 * Which notification emails go out by default, and which of them may use up
 * the school's daily notification email cap.
 *
 * The app channel is on by default for everything. Email is on by default
 * for activity that is about the recipient (a reply to them, a mention, a
 * message, a decision about their membership) and off for activity anyone in
 * a busy community could get dozens of times a day: new posts, likes,
 * comments on posts they only follow and, for staff, every comment and reply.
 * A recipient's explicit choice, stored as a preference row, always wins over
 * these defaults.
 */

export type NotificationAudience = "learner" | "staff";

/** What learners are notified about, each with its own app and email switch. */
export const LEARNER_NOTIFICATION_TYPES = [
  "community_post_created",
  "community_post_liked",
  "community_comment",
  "community_comment_liked",
  "community_reply",
  "community_reply_liked",
  "community_thread_activity",
  "community_mention",
  "community_direct_message",
  "community_membership_granted",
  "community_membership_rejected",
  "community_challenge_completed",
  "course_section_unlocked",
] as const;

/** Learner email that is off until the learner turns it on. */
export const LEARNER_EMAIL_OFF_BY_DEFAULT: ReadonlySet<string> = new Set([
  "community_post_created",
  "community_post_liked",
  "community_comment_liked",
  "community_reply_liked",
  "community_thread_activity",
]);

/** Staff email that is off until the team member turns it on. The app
 * notification still shows every post, comment and reply. */
export const STAFF_EMAIL_OFF_BY_DEFAULT: ReadonlySet<string> = new Set([
  "community_post_created",
  "community_comment",
  "community_reply",
]);

/** Whether `type`'s email is on for someone who has never changed it. */
export function defaultEmailEnabled(
  audience: NotificationAudience,
  type: string,
): boolean {
  return !(
    audience === "learner" ? LEARNER_EMAIL_OFF_BY_DEFAULT : STAFF_EMAIL_OFF_BY_DEFAULT
  ).has(type);
}

/** The recipient's choice when they made one, else the default. */
export function effectiveEmailEnabled(
  audience: NotificationAudience,
  type: string,
  explicit: boolean | null | undefined,
): boolean {
  return explicit ?? defaultEmailEnabled(audience, type);
}

/**
 * The learner notification types whose email is off: those turned off
 * explicitly, and those off by default that were never turned on.
 */
export function learnerEmailOffTypes(
  rows: readonly { type: string; emailEnabled: boolean }[],
): Set<string> {
  const explicit = new Map(rows.map((row) => [row.type, row.emailEnabled]));
  const off = new Set<string>();
  for (const [type, enabled] of explicit) if (!enabled) off.add(type);
  for (const type of LEARNER_EMAIL_OFF_BY_DEFAULT) {
    if (!explicit.has(type)) off.add(type);
  }
  return off;
}

/**
 * How a notification email competes for the school's daily notification cap:
 *
 * - `direct`: about the recipient themselves (a reply to them, a comment on
 *   their post, a mention, a message, a membership decision, a challenge).
 * - `broadcast`: activity they only follow (a new post in a space, a comment
 *   on a thread they are subscribed to) and likes.
 * - `digest`: a learner's daily digest, which sums up many of either.
 */
export type NotificationEmailPriority = "direct" | "broadcast" | "digest";

/** Types that are broadcast whoever receives them. `community_comment` (on
 * the recipient's post) and `community_reply` (to the recipient's comment)
 * are direct; a comment or reply on a post the recipient only follows is
 * `community_thread_activity`. */
export const BROADCAST_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "community_post_created",
  "community_post_liked",
  "community_comment_liked",
  "community_reply_liked",
  "community_thread_activity",
]);

export function notificationEmailPriority(type: string): "direct" | "broadcast" {
  return BROADCAST_NOTIFICATION_TYPES.has(type) ? "broadcast" : "direct";
}

/**
 * The share of the daily notification cap each kind of email may use, counted
 * over all notification email the school sent that day. Broadcast mail stops
 * first, keeping the rest of the day's cap for mail people are waiting for;
 * direct mail stops a little before the cap, so that daily digests, which go
 * out spread over the day, always have room.
 */
export const NOTIFICATION_CAP_SHARES: Record<NotificationEmailPriority, number> = {
  broadcast: 0.6,
  direct: 0.9,
  digest: 1,
};

/** How many notification emails a school may have sent today before one of
 * this priority is held back. */
export function notificationCapLimit(
  cap: number,
  priority: NotificationEmailPriority,
): number {
  return Math.floor(cap * NOTIFICATION_CAP_SHARES[priority]);
}

/** Longest quote of a post or comment in a notification email. */
export const NOTIFICATION_EXCERPT_LENGTH = 160;
