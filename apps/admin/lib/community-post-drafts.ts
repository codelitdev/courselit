import type {
  CommunityPostDraftFailure,
  CommunityPostDraftRepeat,
  CommunityPostDraftStatus,
} from "@courselit/api-contract/community-post-drafts";
import {
  COMMUNITY_POLL_MAX_DURATION_DAYS,
  communityPollOptionLabels,
  communityPollOptionsProblem,
} from "@courselit/api-contract/community-polls";
import {
  isValidTimeZone,
  utcToZonedWallTime,
  zonedWallTimeToUtc,
} from "@courselit/api-contract/events";

/** A draft or scheduled post as `GET /v1/community-post-drafts` returns it. */
export type CommunityPostDraft = {
  id: string;
  spaceId: string | null;
  spaceName: string | null;
  author: { id: string; name: string } | null;
  title: string;
  content: string;
  mediaIds: string[];
  gifUrls: string[];
  videoUrls: string[];
  poll: {
    question?: string;
    options: string[];
    multipleChoice?: boolean;
    durationDays?: number | null;
  } | null;
  status: CommunityPostDraftStatus;
  scheduledAt: string | null;
  timeZone: string | null;
  repeat: CommunityPostDraftRepeat;
  failureReason: CommunityPostDraftFailure | null;
  lastPublishedPostId: string | null;
  lastPublishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** The poll in the composer; `durationDays` is the field's text, empty for no end. */
export type DraftPollForm = {
  question: string;
  options: string[];
  multipleChoice: boolean;
  durationDays: string;
};

/** The composer: `scheduledAt` is wall-clock ("2026-03-16T09:00") in `timeZone`. */
export type CommunityPostDraftForm = {
  spaceId: string;
  title: string;
  content: string;
  when: "draft" | "schedule";
  scheduledAt: string;
  timeZone: string;
  repeat: CommunityPostDraftRepeat;
  /** Null when the post has no poll. */
  poll: DraftPollForm | null;
};

export function emptyDraftPoll(): DraftPollForm {
  return { question: "", options: ["", ""], multipleChoice: false, durationDays: "" };
}

/** Why the poll can't be saved yet, or null when it can (or there is none). */
export function draftPollError(poll: DraftPollForm | null): string | null {
  if (!poll) return null;
  const problem = communityPollOptionsProblem(poll.options);
  if (problem === "too_few_options") return "Fill in at least 2 poll options.";
  if (problem === "too_many_options") return "A poll can have up to 10 options.";
  if (problem === "option_too_long")
    return "Keep each poll option under 100 characters.";
  if (problem === "duplicate_options") return "Each poll option must be different.";
  if (poll.durationDays.trim()) {
    const days = Number(poll.durationDays);
    if (
      !Number.isInteger(days) ||
      days < 1 ||
      days > COMMUNITY_POLL_MAX_DURATION_DAYS
    ) {
      return `Voting can last 1 to ${COMMUNITY_POLL_MAX_DURATION_DAYS} days.`;
    }
  }
  return null;
}

/** The `poll` of a draft's body: null removes it. */
export function draftPollBody(poll: DraftPollForm | null) {
  if (!poll) return null;
  const question = poll.question.trim();
  return {
    ...(question ? { question } : {}),
    options: communityPollOptionLabels(poll.options),
    multipleChoice: poll.multipleChoice,
    durationDays: poll.durationDays.trim() ? Number(poll.durationDays) : null,
  };
}

/** A new post: a draft, with a schedule ready for tomorrow at 9:00 in the admin's zone. */
export function emptyDraftForm(
  spaceId: string,
  timeZone: string,
  now = new Date(),
): CommunityPostDraftForm {
  const tomorrow = utcToZonedWallTime(
    new Date(now.getTime() + 24 * 60 * 60 * 1000),
    timeZone,
  );
  return {
    spaceId,
    title: "",
    content: "",
    when: "draft",
    scheduledAt: `${tomorrow.slice(0, 10)}T09:00`,
    timeZone,
    repeat: "none",
    poll: null,
  };
}

export function draftToForm(
  draft: CommunityPostDraft,
  fallbackTimeZone: string,
  now = new Date(),
): CommunityPostDraftForm {
  const empty = emptyDraftForm(draft.spaceId ?? "", fallbackTimeZone, now);
  const timeZone = draft.timeZone ?? fallbackTimeZone;
  return {
    ...empty,
    spaceId: draft.spaceId ?? "",
    title: draft.title,
    content: draft.content,
    when: draft.status === "scheduled" ? "schedule" : "draft",
    scheduledAt: draft.scheduledAt
      ? utcToZonedWallTime(new Date(draft.scheduledAt), timeZone)
      : empty.scheduledAt,
    timeZone,
    repeat: draft.repeat,
    poll: draft.poll
      ? {
          question: draft.poll.question ?? "",
          options: draft.poll.options,
          multipleChoice: draft.poll.multipleChoice === true,
          durationDays: draft.poll.durationDays ? String(draft.poll.durationDays) : "",
        }
      : null,
  };
}

/** The body for `POST /v1/community-post-drafts` and `PATCH .../:draftId`. */
export function draftContentBody(form: CommunityPostDraftForm) {
  return {
    spaceId: form.spaceId,
    title: form.title.trim(),
    content: form.content,
    poll: draftPollBody(form.poll),
  };
}

/** The body for `POST .../:draftId/schedule`, or why the schedule isn't usable. */
export function draftScheduleBody(
  form: CommunityPostDraftForm,
  now = new Date(),
):
  | {
      ok: true;
      body: { scheduledAt: string; timeZone: string; repeat: CommunityPostDraftRepeat };
    }
  | { ok: false; error: string } {
  if (!isValidTimeZone(form.timeZone)) return { ok: false, error: "Pick a time zone." };
  const at = zonedWallTimeToUtc(form.scheduledAt, form.timeZone);
  if (!at) return { ok: false, error: "Pick a date and time." };
  if (at.getTime() <= now.getTime()) {
    return { ok: false, error: "Pick a time in the future." };
  }
  return {
    ok: true,
    body: {
      scheduledAt: at.toISOString(),
      timeZone: form.timeZone,
      repeat: form.repeat,
    },
  };
}

/** Whether the composer has what publishing needs: a space, a title and some text. */
export function draftFormIsComplete(
  form: Pick<CommunityPostDraftForm, "spaceId" | "title">,
  hasText: boolean,
): boolean {
  return Boolean(form.spaceId) && form.title.trim().length > 0 && hasText;
}

/** "Mon, Mar 16, 9:00 AM GMT+1": a scheduled time in its own zone. */
export function formatDraftSchedule(
  draft: Pick<CommunityPostDraft, "scheduledAt" | "timeZone" | "repeat">,
  locale?: string,
): string | null {
  if (!draft.scheduledAt) return null;
  const when = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: draft.timeZone ?? "UTC",
    timeZoneName: "short",
  }).format(new Date(draft.scheduledAt));
  return draft.repeat === "weekly" ? `${when}, then every week` : when;
}

const FAILURE_MESSAGES: Record<CommunityPostDraftFailure, string> = {
  space_deleted: "Its space was deleted, so it wasn't published. Pick another space.",
  author_removed:
    "The team member it posts as left the team, so it wasn't published. Publish it yourself.",
  incomplete: "It had no title or text, so it wasn't published.",
  publish_failed: "Its attachments couldn't be used, so it wasn't published.",
};

export function draftFailureMessage(
  reason: CommunityPostDraftFailure | null,
): string | null {
  return reason ? FAILURE_MESSAGES[reason] : null;
}

const ERROR_MESSAGES: Record<string, string> = {
  incomplete: "Add a title and some text first.",
  scheduled_in_past: "Pick a time in the future.",
  space_deleted: "Pick a space for this post first.",
  invalid_title: "Add a title first.",
  invalid_content: "The post's text isn't valid. Write it again.",
};

/** A friendly message for an API `details.reason` from the drafts endpoints. */
export function draftErrorMessage(reason: string | undefined): string | null {
  return reason ? (ERROR_MESSAGES[reason] ?? null) : null;
}
