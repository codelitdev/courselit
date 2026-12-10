import {
  COMMUNITY_POLL_MAX_OPTIONS,
  communityPollOptionLabels,
  communityPollOptionsProblem,
} from "@courselit/api-contract/community-polls";

/** A post's poll as the API sends it (`communityPollSchema`). */
export type CommunityPollView = {
  question: string;
  multipleChoice: boolean;
  endsAt: string | null;
  closedAt: string | null;
  closed: boolean;
  options: Array<{ id: string; label: string; votes: number | null }>;
  voters: number;
  viewerOptionIds: string[];
  resultsVisible: boolean;
  canVote: boolean;
  canClose: boolean;
};

/** The poll a member is writing in the post composer. */
export type PollDraft = {
  question: string;
  options: string[];
  multipleChoice: boolean;
  /** A `datetime-local` value in the member's own time zone; empty for no end. */
  endsAt: string;
};

export type PollDraftProblem =
  | "too_few_options"
  | "too_many_options"
  | "option_too_long"
  | "duplicate_options"
  | "poll_ends_in_past";

export function emptyPollDraft(): PollDraft {
  return { question: "", options: ["", ""], multipleChoice: false, endsAt: "" };
}

/** Adds an empty option, up to the limit. */
export function withPollOption(draft: PollDraft): PollDraft {
  if (draft.options.length >= COMMUNITY_POLL_MAX_OPTIONS) return draft;
  return { ...draft, options: [...draft.options, ""] };
}

/** Removes an option, keeping at least two to fill in. */
export function withoutPollOption(draft: PollDraft, index: number): PollDraft {
  if (draft.options.length <= 2) return draft;
  return { ...draft, options: draft.options.filter((_, at) => at !== index) };
}

function endsAtIso(value: string): string | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Why the poll can't be posted yet, or null when it can. */
export function pollDraftProblem(
  draft: PollDraft,
  now = new Date(),
): PollDraftProblem | null {
  const problem = communityPollOptionsProblem(draft.options);
  if (problem) return problem;
  const endsAt = endsAtIso(draft.endsAt);
  if (endsAt && new Date(endsAt).getTime() <= now.getTime()) return "poll_ends_in_past";
  return null;
}

/** The `poll` of a new post's body. */
export function pollDraftBody(draft: PollDraft) {
  const question = draft.question.trim();
  return {
    ...(question ? { question } : {}),
    options: communityPollOptionLabels(draft.options),
    multipleChoice: draft.multipleChoice,
    endsAt: endsAtIso(draft.endsAt),
  };
}

/** The member's picks after choosing an option: one, or toggled in a multiple-choice poll. */
export function pollSelection(
  current: readonly string[],
  optionId: string,
  multipleChoice: boolean,
): string[] {
  if (!multipleChoice) return [optionId];
  return current.includes(optionId)
    ? current.filter((id) => id !== optionId)
    : [...current, optionId];
}
