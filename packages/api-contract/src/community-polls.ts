/**
 * Polls in community posts: limits and the rules the API and both apps share.
 * Kept free of zod so client components can import it.
 */

export const COMMUNITY_POLL_MIN_OPTIONS = 2;
export const COMMUNITY_POLL_MAX_OPTIONS = 10;
export const COMMUNITY_POLL_OPTION_MAX_LENGTH = 100;
export const COMMUNITY_POLL_QUESTION_MAX_LENGTH = 300;
/** The longest a scheduled post's poll can stay open after it is published, in days. */
export const COMMUNITY_POLL_MAX_DURATION_DAYS = 90;

/** Option labels as they are saved: trimmed, without blanks. */
export function communityPollOptionLabels(options: readonly string[]): string[] {
  return options.map((option) => option.trim()).filter(Boolean);
}

/** Whether two options read the same, ignoring case and surrounding spaces. */
export function communityPollOptionsAreUnique(options: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const option of communityPollOptionLabels(options)) {
    const key = option.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/**
 * Why a poll's options can't be used, or null when they can: 2 to 10 options,
 * each with text, none longer than the limit, none repeated.
 */
export function communityPollOptionsProblem(
  options: readonly string[],
):
  | "too_few_options"
  | "too_many_options"
  | "option_too_long"
  | "duplicate_options"
  | null {
  const labels = communityPollOptionLabels(options);
  if (labels.length < COMMUNITY_POLL_MIN_OPTIONS) return "too_few_options";
  if (labels.length > COMMUNITY_POLL_MAX_OPTIONS) return "too_many_options";
  if (labels.some((label) => label.length > COMMUNITY_POLL_OPTION_MAX_LENGTH))
    return "option_too_long";
  if (!communityPollOptionsAreUnique(labels)) return "duplicate_options";
  return null;
}

/** Whether a poll no longer takes votes: closed early, or past its end. */
export function communityPollIsClosed(
  poll: { endsAt: string | Date | null; closedAt: string | Date | null },
  now: Date,
): boolean {
  if (poll.closedAt) return true;
  if (!poll.endsAt) return false;
  return new Date(poll.endsAt).getTime() <= now.getTime();
}

/**
 * Whether the viewer sees the counts: once they voted or the poll closed, and
 * always for the author and moderators.
 */
export function communityPollResultsVisible(input: {
  closed: boolean;
  voted: boolean;
  isAuthor: boolean;
  isModerator: boolean;
}): boolean {
  return input.closed || input.voted || input.isAuthor || input.isModerator;
}

/** A vote's share of all votes, as a whole percent (0 when nobody voted). */
export function communityPollPercent(votes: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((votes / total) * 100);
}
