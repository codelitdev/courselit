import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import {
  type CommunityPollInput,
  type CommunityPostDraftPoll,
  communityPollIsClosed,
  communityPollOptionLabels,
  communityPollOptionsProblem,
  communityPollResultsVisible,
} from "@courselit/api-contract";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { CommunityPostPoll } from "./db/schema/communities.js";
import type { AppDb } from "./types.js";

/**
 * Polls in community posts. A post carries at most one poll (its `poll`
 * column); each member's picks are rows in `community_poll_votes`. Counts are
 * only ever totals: who voted for what never leaves the API.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type CommunityPollDto = {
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

function validation(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

/** Votes exist, so the options can't change and the poll can't go. */
function pollHasVotes(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "poll_has_votes" },
    }),
  };
}

function optionsFrom(labels: readonly string[], clock: Clock) {
  return labels.map((label) => ({
    id: `opt_${uuidv7(clock).replace(/-/g, "")}`,
    label,
  }));
}

function endsAtProblem(endsAt: string | null, now: Date): string | null {
  if (!endsAt) return null;
  const at = new Date(endsAt);
  if (Number.isNaN(at.getTime())) return "invalid_poll_end";
  return at.getTime() <= now.getTime() ? "poll_ends_in_past" : null;
}

/** A new poll for a post, from what the author wrote. */
export function newCommunityPoll(
  input: CommunityPollInput,
  clock: Clock,
): Result<CommunityPostPoll> {
  const problem = communityPollOptionsProblem(input.options);
  if (problem) return validation(problem);
  const endsAt = input.endsAt ? new Date(input.endsAt).toISOString() : null;
  const endProblem = endsAtProblem(endsAt, clock.now());
  if (endProblem) return validation(endProblem);
  return {
    ok: true,
    value: {
      question: input.question?.trim() ?? "",
      options: optionsFrom(communityPollOptionLabels(input.options), clock),
      multipleChoice: input.multipleChoice === true,
      endsAt,
      closedAt: null,
    },
  };
}

/** The poll a draft or scheduled post is published with: it ends `durationDays` from `now`. */
export function communityPollInputFromDraft(
  draft: CommunityPostDraftPoll,
  now: Date,
): CommunityPollInput {
  return {
    question: draft.question,
    options: draft.options,
    multipleChoice: draft.multipleChoice,
    endsAt: draft.durationDays
      ? new Date(now.getTime() + draft.durationDays * 24 * 60 * 60 * 1000).toISOString()
      : null,
  };
}

function sameLabels(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length && left.every((label, index) => label === right[index])
  );
}

/**
 * A post's poll after an edit. `input` replaces the whole poll (undefined
 * leaves it, null removes it); `close` ends voting now. Once anyone voted,
 * the options and the choice type stay as they are and the poll can't be
 * removed; the question and end date can still change, and it can close.
 */
export function editedCommunityPoll(
  existing: CommunityPostPoll | null,
  change: { input?: CommunityPollInput | null; close?: boolean },
  hasVotes: boolean,
  clock: Clock,
): Result<{ poll: CommunityPostPoll | null; changed: boolean }> {
  const now = clock.now();
  let poll = existing;
  let changed = false;
  if (change.input === null) {
    if (existing && hasVotes) return pollHasVotes();
    poll = null;
    changed = existing !== null;
  } else if (change.input !== undefined) {
    const input = change.input;
    const problem = communityPollOptionsProblem(input.options);
    if (problem) return validation(problem);
    const labels = communityPollOptionLabels(input.options);
    const multipleChoice = input.multipleChoice === true;
    const endsAt = input.endsAt ? new Date(input.endsAt).toISOString() : null;
    if (endsAt !== (existing?.endsAt ?? null)) {
      const endProblem = endsAtProblem(endsAt, now);
      if (endProblem) return validation(endProblem);
    }
    const existingLabels = existing?.options.map((option) => option.label) ?? [];
    const sameOptions = existing !== null && sameLabels(labels, existingLabels);
    if (
      existing &&
      hasVotes &&
      (!sameOptions || multipleChoice !== existing.multipleChoice)
    ) {
      return pollHasVotes();
    }
    poll = {
      question: input.question?.trim() ?? "",
      // Unchanged options keep their ids, and so their votes.
      options: sameOptions ? existing!.options : optionsFrom(labels, clock),
      multipleChoice,
      endsAt,
      closedAt: existing?.closedAt ?? null,
    };
    changed =
      !existing ||
      !sameOptions ||
      poll.question !== existing.question ||
      poll.multipleChoice !== existing.multipleChoice ||
      poll.endsAt !== existing.endsAt;
  }
  if (change.close) {
    if (!poll) return validation("no_poll");
    if (!communityPollIsClosed(poll, now)) {
      poll = { ...poll, closedAt: now.toISOString() };
      changed = true;
    }
  }
  return { ok: true, value: { poll, changed } };
}

/**
 * The option ids a vote may use, or why it can't be cast: the poll must be
 * open, the options its own, and only one of them unless it is multiple
 * choice. An empty list takes the vote back.
 */
export function communityPollVoteProblem(
  poll: CommunityPostPoll,
  optionIds: readonly string[],
  now: Date,
): string | null {
  if (communityPollIsClosed(poll, now)) return "poll_closed";
  const unique = new Set(optionIds);
  if (unique.size !== optionIds.length) return "invalid_poll_option";
  const known = new Set(poll.options.map((option) => option.id));
  if (optionIds.some((id) => !known.has(id))) return "invalid_poll_option";
  if (!poll.multipleChoice && optionIds.length > 1) return "single_choice_poll";
  return null;
}

export type CommunityPollTally = {
  /** Votes per option. */
  counts: Map<string, number>;
  /** How many people voted. */
  voters: number;
  /** The viewer's picks. */
  viewerOptionIds: string[];
};

/** Vote totals for posts, and the viewer's own picks. */
export async function communityPollTallies(
  db: AppDb,
  schoolId: string,
  postIds: readonly string[],
  viewerAccountId: string | null,
): Promise<Map<string, CommunityPollTally>> {
  const tallies = new Map<string, CommunityPollTally>();
  if (postIds.length === 0) return tallies;
  const rows = await db
    .select({
      postId: schema.communityPollVotes.postId,
      optionId: schema.communityPollVotes.optionId,
      schoolAccountId: schema.communityPollVotes.schoolAccountId,
    })
    .from(schema.communityPollVotes)
    .where(
      and(
        eq(schema.communityPollVotes.schoolId, schoolId),
        inArray(schema.communityPollVotes.postId, [...postIds]),
      ),
    );
  const voters = new Map<string, Set<string>>();
  for (const row of rows) {
    const tally = tallies.get(row.postId) ?? {
      counts: new Map<string, number>(),
      voters: 0,
      viewerOptionIds: [],
    };
    tally.counts.set(row.optionId, (tally.counts.get(row.optionId) ?? 0) + 1);
    if (viewerAccountId && row.schoolAccountId === viewerAccountId)
      tally.viewerOptionIds.push(row.optionId);
    const people = voters.get(row.postId) ?? new Set<string>();
    people.add(row.schoolAccountId);
    voters.set(row.postId, people);
    tallies.set(row.postId, tally);
  }
  for (const [postId, people] of voters) tallies.get(postId)!.voters = people.size;
  return tallies;
}

/** Whether anyone voted in a post's poll. */
export async function communityPollHasVotes(
  db: AppDb,
  postId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.communityPollVotes.id })
    .from(schema.communityPollVotes)
    .where(eq(schema.communityPollVotes.postId, postId))
    .limit(1);
  return Boolean(row);
}

/**
 * A poll as one viewer sees it. Counts stay hidden until they voted or the
 * poll closed, except from the author and moderators.
 */
export function communityPollView(
  poll: CommunityPostPoll,
  tally: CommunityPollTally | undefined,
  viewer: { isLearner: boolean; isAuthor: boolean; isModerator: boolean },
  now: Date,
): CommunityPollDto {
  const closed = communityPollIsClosed(poll, now);
  const known = new Set(poll.options.map((option) => option.id));
  const viewerOptionIds = (tally?.viewerOptionIds ?? []).filter((id) => known.has(id));
  const resultsVisible = communityPollResultsVisible({
    closed,
    voted: viewerOptionIds.length > 0,
    isAuthor: viewer.isAuthor,
    isModerator: viewer.isModerator,
  });
  return {
    question: poll.question,
    multipleChoice: poll.multipleChoice,
    endsAt: poll.endsAt,
    closedAt: poll.closedAt,
    closed,
    options: poll.options.map((option) => ({
      id: option.id,
      label: option.label,
      votes: resultsVisible ? (tally?.counts.get(option.id) ?? 0) : null,
    })),
    voters: tally?.voters ?? 0,
    viewerOptionIds,
    resultsVisible,
    canVote: viewer.isLearner && !closed,
    canClose: !closed && (viewer.isAuthor || viewer.isModerator),
  };
}

/** Replaces a member's picks in a poll; an empty list removes their vote. */
export async function saveCommunityPollVote(
  db: AppDb,
  input: {
    schoolId: string;
    postId: string;
    schoolAccountId: string;
    optionIds: readonly string[];
  },
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  await db.transaction(async (tx) => {
    // Votes in a poll are saved one after another: two at once from the same
    // member would each find nothing to replace, and both would count.
    await tx
      .select({ id: schema.communityPosts.id })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.id, input.postId))
      .for("update");
    await tx
      .delete(schema.communityPollVotes)
      .where(
        and(
          eq(schema.communityPollVotes.postId, input.postId),
          eq(schema.communityPollVotes.schoolAccountId, input.schoolAccountId),
        ),
      );
    if (input.optionIds.length === 0) return;
    await tx
      .insert(schema.communityPollVotes)
      .values(
        input.optionIds.map((optionId) => ({
          id: uuidv7(clock),
          schoolId: input.schoolId,
          postId: input.postId,
          optionId,
          schoolAccountId: input.schoolAccountId,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();
  });
}

/** Removes every vote in a post's poll, when its options are replaced or it is removed. */
export async function clearCommunityPollVotes(
  db: AppDb,
  postId: string,
): Promise<void> {
  await db
    .delete(schema.communityPollVotes)
    .where(eq(schema.communityPollVotes.postId, postId));
}
