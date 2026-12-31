import type { Clock } from "@codelitdev/platform";
import {
  communityPollIsClosed,
  communityPollOptionsProblem,
  communityPollPercent,
  communityPollResultsVisible,
} from "@courselit/api-contract/community-polls";
import { describe, expect, it } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  communityPollInputFromDraft,
  communityPollView,
  communityPollVoteProblem,
  editedCommunityPoll,
  newCommunityPoll,
  saveCommunityPollVote,
} from "./community-polls.js";
import * as schema from "./db/schema/index.js";
import type { CommunityPostPoll } from "./db/schema/communities.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import type { AppDb } from "./types.js";

function settableClock(start: string): Clock & { set(at: Date): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(next: Date) {
      at = next;
    },
  };
}

const START = "2026-03-04T00:00:00.000Z";

function built(input: Parameters<typeof newCommunityPoll>[0], clock: Clock) {
  const result = newCommunityPoll(input, clock);
  if (!result.ok) throw new Error("poll_not_built");
  return result.value;
}

describe("poll rules shared by the API and apps", () => {
  it("needs 2 to 10 distinct options", () => {
    expect(communityPollOptionsProblem(["Yes"])).toBe("too_few_options");
    expect(communityPollOptionsProblem(["Yes", "  "])).toBe("too_few_options");
    expect(
      communityPollOptionsProblem(Array.from({ length: 11 }, (_, i) => `O${i}`)),
    ).toBe("too_many_options");
    expect(communityPollOptionsProblem(["Yes", " yes "])).toBe("duplicate_options");
    expect(communityPollOptionsProblem(["Yes", "x".repeat(101)])).toBe(
      "option_too_long",
    );
    expect(communityPollOptionsProblem(["Yes", "No"])).toBeNull();
  });

  it("closes early or at its end, and shows results to voters, authors and moderators", () => {
    const now = new Date(START);
    expect(communityPollIsClosed({ endsAt: null, closedAt: null }, now)).toBe(false);
    expect(communityPollIsClosed({ endsAt: START, closedAt: null }, now)).toBe(true);
    expect(
      communityPollIsClosed({ endsAt: "2026-03-05T00:00:00Z", closedAt: START }, now),
    ).toBe(true);
    const hidden = { closed: false, voted: false, isAuthor: false, isModerator: false };
    expect(communityPollResultsVisible(hidden)).toBe(false);
    expect(communityPollResultsVisible({ ...hidden, voted: true })).toBe(true);
    expect(communityPollResultsVisible({ ...hidden, closed: true })).toBe(true);
    expect(communityPollResultsVisible({ ...hidden, isAuthor: true })).toBe(true);
    expect(communityPollResultsVisible({ ...hidden, isModerator: true })).toBe(true);
    expect(communityPollPercent(1, 3)).toBe(33);
    expect(communityPollPercent(0, 0)).toBe(0);
  });
});

describe("community poll logic", () => {
  const clock = settableClock(START);

  it("builds a poll and refuses an end in the past", () => {
    const poll = built(
      {
        question: " Which day? ",
        options: [" Mon ", "Tue"],
        endsAt: "2026-03-05T00:00:00Z",
      },
      clock,
    );
    expect(poll).toMatchObject({
      question: "Which day?",
      multipleChoice: false,
      endsAt: "2026-03-05T00:00:00.000Z",
      closedAt: null,
    });
    expect(poll.options.map((option) => option.label)).toEqual(["Mon", "Tue"]);
    expect(new Set(poll.options.map((option) => option.id)).size).toBe(2);
    const past = newCommunityPoll({ options: ["A", "B"], endsAt: START }, clock);
    expect(past.ok).toBe(false);
  });

  it("turns a draft's duration into an end date at publish time", () => {
    const input = communityPollInputFromDraft(
      { options: ["A", "B"], durationDays: 3 },
      new Date(START),
    );
    expect(input.endsAt).toBe("2026-03-07T00:00:00.000Z");
    expect(
      communityPollInputFromDraft({ options: ["A", "B"] }, new Date(START)).endsAt,
    ).toBeNull();
  });

  it("locks the options once anyone voted, but allows the question, end and closing", () => {
    const poll = built({ options: ["A", "B"] }, clock);
    const newOptions = editedCommunityPoll(
      poll,
      { input: { options: ["A", "C"] } },
      true,
      clock,
    );
    expect(newOptions.ok).toBe(false);
    if (!newOptions.ok) expect(newOptions.error.code).toBe("conflict");
    const choiceType = editedCommunityPoll(
      poll,
      { input: { options: ["A", "B"], multipleChoice: true } },
      true,
      clock,
    );
    expect(choiceType.ok).toBe(false);
    expect(editedCommunityPoll(poll, { input: null }, true, clock).ok).toBe(false);

    const question = editedCommunityPoll(
      poll,
      {
        input: {
          options: ["A", "B"],
          question: "New?",
          endsAt: "2026-04-01T00:00:00Z",
        },
      },
      true,
      clock,
    );
    expect(question.ok && question.value.poll?.options).toEqual(poll.options);
    expect(question.ok && question.value.changed).toBe(true);

    const closed = editedCommunityPoll(poll, { close: true }, true, clock);
    expect(closed.ok && closed.value.poll?.closedAt).toBe(START);

    // Without votes, anything goes; new options get new ids.
    const replaced = editedCommunityPoll(
      poll,
      { input: { options: ["X", "Y", "Z"] } },
      false,
      clock,
    );
    expect(replaced.ok && replaced.value.poll?.options.map((o) => o.label)).toEqual([
      "X",
      "Y",
      "Z",
    ]);
    const removed = editedCommunityPoll(poll, { input: null }, false, clock);
    expect(removed.ok && removed.value.poll).toBeNull();
    const nothing = editedCommunityPoll(null, { close: true }, false, clock);
    expect(nothing.ok).toBe(false);
  });

  it("checks a vote against the poll", () => {
    const poll = built({ options: ["A", "B", "C"] }, clock);
    const [a, b] = poll.options.map((option) => option.id);
    const now = new Date(START);
    expect(communityPollVoteProblem(poll, [a!], now)).toBeNull();
    expect(communityPollVoteProblem(poll, [], now)).toBeNull();
    expect(communityPollVoteProblem(poll, [a!, b!], now)).toBe("single_choice_poll");
    expect(
      communityPollVoteProblem({ ...poll, multipleChoice: true }, [a!, b!], now),
    ).toBeNull();
    expect(communityPollVoteProblem(poll, [a!, a!], now)).toBe("invalid_poll_option");
    expect(communityPollVoteProblem(poll, ["opt_other"], now)).toBe(
      "invalid_poll_option",
    );
    expect(communityPollVoteProblem({ ...poll, closedAt: START }, [a!], now)).toBe(
      "poll_closed",
    );
  });

  it("hides counts until the viewer may see them", () => {
    const poll: CommunityPostPoll = built({ options: ["A", "B"] }, clock);
    const [a] = poll.options.map((option) => option.id);
    const tally = { counts: new Map([[a!, 2]]), voters: 2, viewerOptionIds: [] };
    const now = new Date(START);
    const member = { isLearner: true, isAuthor: false, isModerator: false };
    const hidden = communityPollView(poll, tally, member, now);
    expect(hidden.resultsVisible).toBe(false);
    expect(hidden.options.map((option) => option.votes)).toEqual([null, null]);
    expect(hidden.voters).toBe(2);
    expect(hidden).toMatchObject({ canVote: true, canClose: false });
    const voted = communityPollView(
      poll,
      { ...tally, viewerOptionIds: [a!] },
      member,
      now,
    );
    expect(voted.options.map((option) => option.votes)).toEqual([2, 0]);
    const author = communityPollView(poll, tally, { ...member, isAuthor: true }, now);
    expect(author).toMatchObject({ resultsVisible: true, canClose: true });
    const closed = communityPollView({ ...poll, closedAt: START }, tally, member, now);
    expect(closed).toMatchObject({
      closed: true,
      resultsVisible: true,
      canVote: false,
    });
  });
});

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

type PollBody = {
  question: string;
  closed: boolean;
  options: Array<{ id: string; label: string; votes: number | null }>;
  voters: number;
  viewerOptionIds: string[];
  resultsVisible: boolean;
  canVote: boolean;
  canClose: boolean;
};

async function setup() {
  const clock = settableClock(START);
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  const world = await seedWorld(runtime, clock);
  const ownerHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const [community] = await runtime.db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const listed = await dispatch(runtime, {
    method: "GET",
    path: "/v1/spaces",
    headers: ownerHeaders,
  });
  const spaceId = (listed.body as { items: Array<{ id: string }> }).items[0]!.id;

  let memberships = 0;
  const member = async (email: string, role: "post" | "moderate" = "post") => {
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email.split("@")[0],
      },
    });
    expect(signedUp.status).toBe(201);
    const [account] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    memberships += 1;
    await runtime.db.insert(schema.learnerMemberships).values({
      id: `99999999-9999-4999-8999-${String(memberships).padStart(12, "0")}`,
      publicId: `lrm_poll_${memberships}`,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: community!.publicId,
      paymentPlanId: null,
      status: "active",
      role,
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    return {
      accountId: account!.id,
      headers: {
        cookie: learnerCookie(signedUp),
        "x-school-id": world.schoolA.publicId,
      },
    };
  };
  const author = await member("poll-author@example.com");
  const voter = await member("poll-voter@example.com");
  const other = await member("poll-other@example.com");
  const moderator = await member("poll-moderator@example.com", "moderate");

  const createPoll = async (poll: object) => {
    const created = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${spaceId}/posts`,
      headers: author.headers,
      body: { title: "When should we meet?", content: "Pick a day", poll },
    });
    return created;
  };
  const read = async (headers: Record<string, string>, postId: string) => {
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/spaces/${spaceId}/posts/${postId}`,
      headers,
    });
    expect(response.status).toBe(200);
    return (response.body as { poll: PollBody }).poll;
  };
  const vote = (headers: Record<string, string>, postId: string, optionIds: string[]) =>
    dispatch(runtime, {
      method: "PUT",
      path: `/v1/learner/community-posts/${postId}/poll/vote`,
      headers,
      body: { optionIds },
    });
  const patch = (headers: Record<string, string>, postId: string, body: object) =>
    dispatch(runtime, {
      method: "PATCH",
      path: `/v1/learner/community-posts/${postId}`,
      headers,
      body,
    });
  return {
    runtime,
    clock,
    world,
    spaceId,
    ownerHeaders,
    author,
    voter,
    other,
    moderator,
    createPoll,
    read,
    vote,
    patch,
  };
}

describe.serial("polls in community posts (#1048)", () => {
  it("lets members vote and change their vote, and shows counts only after voting", async () => {
    const t = await setup();
    try {
      const invalid = await t.createPoll({ options: ["Only one"] });
      expect(invalid.status).toBe(400);
      const created = await t.createPoll({ options: ["Mon", "Tue", "Wed"] });
      expect(created.status).toBe(201);
      const postId = (created.body as { id: string }).id;

      const before = await t.read(t.other.headers, postId);
      expect(before).toMatchObject({
        question: "",
        resultsVisible: false,
        canVote: true,
        voters: 0,
      });
      expect(before.options.every((option) => option.votes === null)).toBe(true);
      const [mon, tue, wed] = before.options.map((option) => option.id);

      // The author always sees results.
      expect((await t.read(t.author.headers, postId)).resultsVisible).toBe(true);

      const two = await t.vote(t.voter.headers, postId, [mon!, tue!]);
      expect(two.status).toBe(400);
      const voted = await t.vote(t.voter.headers, postId, [mon!]);
      expect(voted.status).toBe(200);
      expect((voted.body as { poll: PollBody }).poll).toMatchObject({
        viewerOptionIds: [mon],
        resultsVisible: true,
        voters: 1,
      });
      const changed = await t.vote(t.voter.headers, postId, [wed!]);
      const poll = (changed.body as { poll: PollBody }).poll;
      expect(poll.options.map((option) => option.votes)).toEqual([0, 0, 1]);

      // Others still don't see counts, and never see who voted.
      const others = await t.read(t.other.headers, postId);
      expect(others).toMatchObject({
        resultsVisible: false,
        voters: 1,
        viewerOptionIds: [],
      });
      expect(JSON.stringify(others)).not.toContain(t.voter.accountId);

      // A moderator sees results without voting.
      expect((await t.read(t.moderator.headers, postId)).resultsVisible).toBe(true);

      const withdrawn = await t.vote(t.voter.headers, postId, []);
      expect((withdrawn.body as { poll: PollBody }).poll.voters).toBe(0);

      // The feed carries the poll too.
      const feed = await dispatch(t.runtime, {
        method: "GET",
        path: "/v1/learner/feed",
        headers: t.other.headers,
      });
      const item = (
        feed.body as { items: Array<{ id: string; poll: PollBody | null }> }
      ).items.find((entry) => entry.id === postId);
      expect(item?.poll?.options).toHaveLength(3);
    } finally {
      await t.runtime.close();
    }
  });

  it("locks the post before replacing a vote, so votes sent at once don't add up", async () => {
    const t = await setup();
    try {
      const created = await t.createPoll({ options: ["Mon", "Tue"] });
      const postId = (created.body as { id: string }).id;
      const poll = await t.read(t.voter.headers, postId);
      const [post] = await t.runtime.db
        .select({ id: schema.communityPosts.id })
        .from(schema.communityPosts)
        .where(eq(schema.communityPosts.publicId, postId));
      // The test database runs one transaction at a time, so the race itself
      // can't happen here; the order of the statements is what prevents it.
      const queries: string[] = [];
      const db = drizzle(t.runtime.client as PGlite, {
        logger: { logQuery: (query) => queries.push(query) },
      }) as unknown as AppDb;
      await saveCommunityPollVote(
        db,
        {
          schoolId: t.world.schoolA.id,
          postId: post!.id,
          schoolAccountId: t.voter.accountId,
          optionIds: [poll.options[0]!.id],
        },
        t.clock,
      );
      const statements = queries.filter((query) =>
        /^(select|delete|insert)/.test(query),
      );
      expect(statements).toHaveLength(3);
      expect(statements[0]).toMatch(/from "community_posts" .* for update$/);
      expect(statements[1]).toStartWith('delete from "community_poll_votes"');
    } finally {
      await t.runtime.close();
    }
  });

  it("takes several picks in a multiple-choice poll and none after it closes", async () => {
    const t = await setup();
    try {
      const created = await t.createPoll({
        options: ["A", "B"],
        multipleChoice: true,
        endsAt: "2026-03-05T00:00:00.000Z",
      });
      const postId = (created.body as { id: string }).id;
      const ids = (await t.read(t.voter.headers, postId)).options.map(
        (option) => option.id,
      );
      expect((await t.vote(t.voter.headers, postId, ids)).status).toBe(200);

      t.clock.set(new Date("2026-03-05T00:00:01.000Z"));
      const late = await t.vote(t.other.headers, postId, [ids[0]!]);
      expect(late.status).toBe(409);
      const after = await t.read(t.other.headers, postId);
      expect(after).toMatchObject({
        closed: true,
        resultsVisible: true,
        canVote: false,
      });
      expect(after.options.map((option) => option.votes)).toEqual([1, 1]);
    } finally {
      await t.runtime.close();
    }
  });

  it("locks the options once anyone voted, and lets the author or a moderator close it", async () => {
    const t = await setup();
    try {
      const created = await t.createPoll({ options: ["A", "B"] });
      const postId = (created.body as { id: string }).id;

      // Before any vote, the author may change the options.
      const reworded = await t.patch(t.author.headers, postId, {
        poll: { options: ["A", "B", "C"] },
      });
      expect(reworded.status).toBe(200);
      const ids = (await t.read(t.voter.headers, postId)).options.map(
        (option) => option.id,
      );
      await t.vote(t.voter.headers, postId, [ids[2]!]);

      const changed = await t.patch(t.author.headers, postId, {
        poll: { options: ["A", "B", "D"] },
      });
      expect(changed.status).toBe(409);
      const removed = await t.patch(t.author.headers, postId, { poll: null });
      expect(removed.status).toBe(409);
      const question = await t.patch(t.author.headers, postId, {
        poll: { options: ["A", "B", "C"], question: "Which letter?" },
      });
      expect(question.status).toBe(200);
      expect((question.body as { poll: PollBody }).poll).toMatchObject({
        question: "Which letter?",
        voters: 1,
      });

      // Only the author or a moderator may close it.
      expect((await t.patch(t.other.headers, postId, { closePoll: true })).status).toBe(
        403,
      );
      expect((await t.patch(t.other.headers, postId, { poll: null })).status).toBe(403);
      const closed = await t.patch(t.moderator.headers, postId, { closePoll: true });
      expect(closed.status).toBe(200);
      expect((closed.body as { poll: PollBody }).poll).toMatchObject({
        closed: true,
        canClose: false,
      });
      expect((await t.vote(t.other.headers, postId, [ids[0]!])).status).toBe(409);
    } finally {
      await t.runtime.close();
    }
  });

  it("publishes a scheduled post's poll with its end counted from publishing", async () => {
    const t = await setup();
    try {
      const draft = await dispatch(t.runtime, {
        method: "POST",
        path: "/v1/community-post-drafts",
        headers: t.ownerHeaders,
        body: {
          spaceId: t.spaceId,
          title: "Weekly check-in",
          content: "How did it go?",
          poll: { options: ["Great", "Fine"], durationDays: 2 },
        },
      });
      expect(draft.status).toBe(201);
      expect((draft.body as { poll: unknown }).poll).toMatchObject({ durationDays: 2 });
      t.clock.set(new Date("2026-03-10T00:00:00.000Z"));
      const published = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/community-post-drafts/${(draft.body as { id: string }).id}/publish`,
        headers: t.ownerHeaders,
      });
      expect(published.status).toBe(201);
      expect((published.body as { poll: unknown }).poll).toMatchObject({
        endsAt: "2026-03-12T00:00:00.000Z",
        resultsVisible: true,
      });
    } finally {
      await t.runtime.close();
    }
  });
});
