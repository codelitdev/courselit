import { utcToZonedWallTime, zonedWallTimeToUtc } from "./events.js";

/**
 * Community post drafts and scheduled posts: the team writes a post now and
 * publishes it later, by hand or at a set time. Shared by the API (the worker
 * that publishes due posts) and the admin app.
 */
export const COMMUNITY_POST_DRAFT_STATUSES = ["draft", "scheduled"] as const;
export type CommunityPostDraftStatus = (typeof COMMUNITY_POST_DRAFT_STATUSES)[number];

/** How often a scheduled post is published again. */
export const COMMUNITY_POST_DRAFT_REPEATS = ["none", "weekly"] as const;
export type CommunityPostDraftRepeat = (typeof COMMUNITY_POST_DRAFT_REPEATS)[number];

/**
 * Why the worker could not publish a due post and turned it back into a draft:
 * its space was deleted, the team member it posts as left the team, it was
 * missing a title or text, or its attachments were no longer usable.
 */
export const COMMUNITY_POST_DRAFT_FAILURES = [
  "space_deleted",
  "author_removed",
  "incomplete",
  "publish_failed",
] as const;
export type CommunityPostDraftFailure = (typeof COMMUNITY_POST_DRAFT_FAILURES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/**
 * The next time a weekly post goes out after `scheduledAt`: the same weekday
 * and wall-clock time in `timeZone` a week later (so 09:00 stays 09:00 across
 * daylight-saving changes), skipping weeks that are already past `now`, as
 * when the worker was down.
 */
export function nextWeeklyOccurrence(
  scheduledAt: Date,
  timeZone: string,
  now: Date,
): Date {
  const wall = utcToZonedWallTime(scheduledAt, timeZone);
  const date = wall.slice(0, 10);
  const time = wall.slice(11, 16);
  const day = Date.parse(`${date}T00:00:00Z`);
  // Jump straight to about the right week, then step.
  const behind = Math.max(
    0,
    Math.floor((now.getTime() - scheduledAt.getTime()) / WEEK_MS),
  );
  for (let week = Math.max(1, behind); week < behind + 4; week += 1) {
    const next = new Date(day + week * WEEK_MS).toISOString().slice(0, 10);
    const at =
      zonedWallTimeToUtc(`${next}T${time}`, timeZone) ??
      new Date(scheduledAt.getTime() + week * WEEK_MS);
    if (at.getTime() > now.getTime()) return at;
  }
  return new Date(scheduledAt.getTime() + (behind + 4) * WEEK_MS);
}
