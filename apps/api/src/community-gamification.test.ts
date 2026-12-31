import { afterEach, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import {
  learnerLeaderboardEntries,
  pointsForNewComment,
  pointsForNewPost,
} from "./community-gamification.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

type Who = { headers: Record<string, string>; accountId: string; publicId: string };
type Entry = {
  rank: number;
  points: number;
  member: { id: string; name: string } | null;
  isViewer: boolean;
};
type Summary = {
  enabled: boolean;
  points: { week: number; month: number; allTime: number };
  weekRank: number | null;
  streak: { current: number; longest: number; activeToday: boolean };
  topThisWeek: Entry[];
  challenges: Array<{
    id: string;
    joined: boolean;
    progress: number;
    completedAt: string | null;
    status: string;
  }>;
};

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function settableClock(start: string): Clock & { set(at: string): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(next: string) {
      at = new Date(next);
    },
  };
}

// 2026-03-11 is a Wednesday.
const START = "2026-03-11T10:00:00.000Z";

async function setup() {
  const clock = settableClock(START);
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  openRuntimes.push(runtime);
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
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const communityId = community!.publicId;
  const listed = await dispatch(runtime, {
    method: "GET",
    path: "/v1/spaces",
    headers: ownerHeaders,
  });
  const generalId = (listed.body as { items: Array<{ id: string }> }).items[0]!.id;
  const created = await dispatch(runtime, {
    method: "POST",
    path: "/v1/spaces",
    headers: ownerHeaders,
    body: {
      name: "Wins",
      whoCanPost: "members",
      unlocks: [{ entityType: "community", planIds: [] }],
    },
  });
  const winsId = (created.body as { id: string }).id;

  let memberships = 0;
  const member = async (email: string): Promise<Who> => {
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
      .select({
        id: schema.schoolAccounts.id,
        publicId: schema.schoolAccounts.publicId,
      })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    memberships += 1;
    await runtime.db.insert(schema.learnerMemberships).values({
      id: `99999999-9999-4999-8997-${String(memberships).padStart(12, "0")}`,
      publicId: `lrm_gamification_${memberships}`,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: communityId,
      paymentPlanId: null,
      status: "active",
      role: "post",
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    return {
      accountId: account!.id,
      publicId: account!.publicId,
      headers: {
        cookie: learnerCookie(signedUp),
        "x-school-id": world.schoolA.publicId,
      },
    };
  };

  const call = async (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) => dispatch(runtime, { method, path, headers, body });

  const post = async (
    who: Who,
    opts: { at?: string; spaceId?: string; poll?: object } = {},
  ) => {
    if (opts.at) clock.set(opts.at);
    const response = await call(
      "POST",
      `/v1/learner/spaces/${opts.spaceId ?? generalId}/posts`,
      who.headers,
      { title: "Hello", content: "Body", ...(opts.poll ? { poll: opts.poll } : {}) },
    );
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const comment = async (who: Who, postId: string, at?: string) => {
    if (at) clock.set(at);
    const response = await call(
      "POST",
      `/v1/learner/community-posts/${postId}/comments`,
      who.headers,
      { content: "Nice" },
    );
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const react = async (
    who: Who,
    entityId: string,
    emoji = "🎉",
    entityType = "post",
  ) => {
    const response = await call(
      "POST",
      `/v1/learner/communities/${communityId}/reactions`,
      who.headers,
      { entityType, entityId, emoji },
    );
    expect(response.status).toBe(200);
    return response.body as { active: boolean };
  };
  const summary = async (who: Who) => {
    const response = await call(
      "GET",
      `/v1/learner/communities/${communityId}/gamification`,
      who.headers,
    );
    expect(response.status).toBe(200);
    return response.body as Summary;
  };
  const leaderboard = async (who: Who, period = "week") => {
    const response = await call(
      "GET",
      `/v1/learner/communities/${communityId}/leaderboard?period=${period}`,
      who.headers,
    );
    expect(response.status).toBe(200);
    return response.body as {
      since: string | null;
      items: Entry[];
      viewer: { rank: number | null; points: number };
    };
  };
  const settings = (body: object) =>
    call("PATCH", `/v1/communities/${communityId}/gamification`, ownerHeaders, body);
  const total = async (who: Who) => (await summary(who)).points.allTime;
  const showInDirectory = async (who: Who) => {
    await runtime.db
      .update(schema.communities)
      .set({ directoryEnabled: true })
      .where(eq(schema.communities.id, community!.id));
    await runtime.db.insert(schema.communityMemberProfiles).values({
      id: crypto.randomUUID(),
      schoolId: world.schoolA.id,
      communityId: community!.id,
      schoolAccountId: who.accountId,
      showInDirectory: true,
      customFields: {},
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
  };
  const ledger = () => runtime.db.select().from(schema.communityPointEvents);

  return {
    runtime,
    clock,
    world,
    community: community!,
    communityId,
    ownerHeaders,
    generalId,
    winsId,
    member,
    call,
    post,
    comment,
    react,
    summary,
    leaderboard,
    settings,
    total,
    showInDirectory,
    ledger,
  };
}

describe("learnerLeaderboardEntries", () => {
  it("hides members who aren't in the directory, but never the viewer", () => {
    const rows = [
      {
        accountId: "a",
        points: 9,
        rank: 1,
        publicId: "cnt_a",
        name: "Ann",
        imageUrl: null,
      },
      {
        accountId: "b",
        points: 5,
        rank: 2,
        publicId: "cnt_b",
        name: "Bo",
        imageUrl: null,
      },
      {
        accountId: "c",
        points: 5,
        rank: 2,
        publicId: "cnt_c",
        name: "Cy",
        imageUrl: null,
      },
    ];
    expect(learnerLeaderboardEntries(rows, new Set(["a"]), "c")).toEqual([
      {
        rank: 1,
        points: 9,
        isViewer: false,
        member: { id: "cnt_a", name: "Ann", imageUrl: null },
      },
      { rank: 2, points: 5, isViewer: false, member: null },
      {
        rank: 2,
        points: 5,
        isViewer: true,
        member: { id: "cnt_c", name: "Cy", imageUrl: null },
      },
    ]);
  });
});

describe.serial("community gamification (#993)", () => {
  it("is off by default and earns nothing until the owner turns it on", async () => {
    const t = await setup();
    const alice = await t.member("alice@example.com");
    const read = await t.call(
      "GET",
      `/v1/communities/${t.communityId}/gamification`,
      t.ownerHeaders,
    );
    expect(read.body).toEqual({
      communityId: t.communityId,
      enabled: false,
      points: { post: 5, comment: 2, reactionReceived: 1, pollVote: 1, eventRsvp: 2 },
      reactionPointsDailyCap: 20,
    });
    await t.post(alice);
    expect(await t.ledger()).toHaveLength(0);
    const off = await t.summary(alice);
    expect(off.enabled).toBe(false);
    expect(off.topThisWeek).toEqual([]);
    const board = await t.call(
      "GET",
      `/v1/learner/communities/${t.communityId}/leaderboard`,
      alice.headers,
    );
    expect(board.status).toBe(404);

    const on = await t.settings({ enabled: true, points: { post: 10 } });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({
      enabled: true,
      points: { post: 10, comment: 2 },
    });
    expect((await t.settings({ points: { post: 101 } })).status).toBe(400);
    await t.post(alice);
    expect(await t.total(alice)).toBe(10);
    // The member's profile says it is on, for the storefront's navigation.
    const profile = await t.call(
      "GET",
      `/v1/learner/communities/${t.communityId}/profile`,
      alice.headers,
    );
    expect(profile.body).toMatchObject({ gamificationEnabled: true });
  });

  it("awards posts, comments and reactions from others, and takes them back", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const bob = await t.member("bob@example.com");
    const postId = await t.post(alice);
    expect(await t.total(alice)).toBe(5);
    const commentId = await t.comment(bob, postId);
    expect(await t.total(bob)).toBe(2);

    // Reacting to your own post earns nothing; someone else's reaction does.
    await t.react(alice, postId);
    expect(await t.total(alice)).toBe(5);
    await t.react(bob, postId);
    await t.react(bob, postId, "👍");
    expect(await t.total(alice)).toBe(7);
    // Taking a reaction back takes its point back.
    expect((await t.react(bob, postId, "👍")).active).toBe(false);
    expect(await t.total(alice)).toBe(6);
    await t.react(alice, commentId, "❤️", "comment");
    expect(await t.total(bob)).toBe(3);

    // Deleting the post takes back its points, its comments' and the reactions to them.
    const removed = await t.call(
      "DELETE",
      `/v1/learner/community-posts/${postId}`,
      alice.headers,
    );
    expect(removed.status).toBe(200);
    expect(await t.total(alice)).toBe(0);
    expect(await t.total(bob)).toBe(0);
    // The ledger keeps every award and take-back.
    const rows = await t.ledger();
    expect(rows.filter((row) => row.points > 0)).toHaveLength(5);
    expect(rows.filter((row) => row.points < 0)).toHaveLength(5);
    expect(rows.reduce((sum, row) => sum + row.points, 0)).toBe(0);
  });

  it("earns a muted member nothing for writing in a course discussion", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const input = { schoolId: t.world.schoolA.id, schoolAccountId: alice.accountId };
    const mute = (mutedUntil: Date | null) =>
      t.runtime.db
        .update(schema.learnerMemberships)
        .set({ mutedAt: t.clock.now(), mutedUntil })
        .where(eq(schema.learnerMemberships.schoolAccountId, alice.accountId));

    await mute(null);
    await pointsForNewPost(
      t.runtime.db,
      { ...input, postId: crypto.randomUUID() },
      t.clock,
    );
    await pointsForNewComment(
      t.runtime.db,
      { ...input, commentId: crypto.randomUUID() },
      t.clock,
    );
    expect(await t.ledger()).toHaveLength(0);

    // A mute that has run out no longer counts.
    await mute(new Date(t.clock.now().getTime() - 1));
    await pointsForNewComment(
      t.runtime.db,
      { ...input, commentId: crypto.randomUUID() },
      t.clock,
    );
    expect(await t.total(alice)).toBe(2);
  });

  it("caps reaction points a day in the school's time zone", async () => {
    const t = await setup();
    await t.settings({ enabled: true, reactionPointsDailyCap: 3 });
    await t.runtime.db
      .update(schema.schools)
      .set({ timeZone: "Asia/Kolkata" })
      .where(eq(schema.schools.id, t.world.schoolA.id));
    const alice = await t.member("alice@example.com");
    const fans = await Promise.all(
      ["f1", "f2", "f3", "f4"].map((name) => t.member(`${name}@example.com`)),
    );
    // 17:00 UTC is 22:30 in Kolkata.
    const postId = await t.post(alice, { at: "2026-03-11T17:00:00.000Z" });
    for (const fan of fans) await t.react(fan, postId);
    expect(await t.total(alice)).toBe(5 + 3);
    // 19:00 UTC is already the next day in Kolkata: the cap starts over.
    t.clock.set("2026-03-11T19:00:00.000Z");
    await t.react(fans[0]!, postId, "👍");
    expect(await t.total(alice)).toBe(9);
    const days = new Set((await t.ledger()).map((row) => row.day));
    expect([...days].sort()).toEqual(["2026-03-11", "2026-03-12"]);
  });

  it("awards a vote in someone else's poll once, and takes it back when withdrawn", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const bob = await t.member("bob@example.com");
    const postId = await t.post(alice, { poll: { options: ["Mon", "Tue"] } });
    const read = await t.call(
      "GET",
      `/v1/learner/spaces/${t.generalId}/posts/${postId}`,
      alice.headers,
    );
    const options = (read.body as { poll: { options: Array<{ id: string }> } }).poll
      .options;
    const vote = (who: Who, optionIds: string[]) =>
      t.call("PUT", `/v1/learner/community-posts/${postId}/poll/vote`, who.headers, {
        optionIds,
      });
    expect((await vote(bob, [options[0]!.id])).status).toBe(200);
    expect((await vote(bob, [options[1]!.id])).status).toBe(200);
    expect(await t.total(bob)).toBe(1);
    // Voting in your own poll earns nothing.
    await vote(alice, [options[0]!.id]);
    expect(await t.total(alice)).toBe(5);
    await vote(bob, []);
    expect(await t.total(bob)).toBe(0);
    await vote(bob, [options[0]!.id]);
    expect(await t.total(bob)).toBe(1);
  });

  it("ranks members by period, shares ranks on ties and drops banned and muted members", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const bob = await t.member("bob@example.com");
    const carol = await t.member("carol@example.com");
    const dan = await t.member("dan@example.com");
    // Last month: Bob posts three times.
    for (const at of [
      "2026-02-20T10:00:00.000Z",
      "2026-02-20T11:00:00.000Z",
      "2026-02-20T12:00:00.000Z",
    ])
      await t.post(bob, { at });
    // Last week (Monday 2 March): Carol posts twice.
    await t.post(carol, { at: "2026-03-02T10:00:00.000Z" });
    await t.post(carol, { at: "2026-03-02T11:00:00.000Z" });
    // This week (from Monday 9 March): Alice and Dan post once each.
    await t.post(alice, { at: "2026-03-10T10:00:00.000Z" });
    await t.post(dan, { at: START });

    const week = await t.leaderboard(alice, "week");
    expect(week.since).toBe("2026-03-09");
    expect(week.items.map((item) => [item.rank, item.points])).toEqual([
      [1, 5],
      [1, 5],
    ]);
    expect(week.viewer).toEqual({ rank: 1, points: 5 });
    // Nobody but the viewer is in the directory, so the others are hidden.
    const others = week.items.filter((item) => !item.isViewer);
    expect(others.map((item) => item.member)).toEqual([null]);
    const own = week.items.find((item) => item.isViewer);
    expect(own?.member?.id).toBe(alice.publicId);

    const month = await t.leaderboard(alice, "month");
    expect(month.since).toBe("2026-03-01");
    expect(month.items.map((item) => item.points)).toEqual([10, 5, 5]);
    const all = await t.leaderboard(alice, "all");
    expect(all.items.map((item) => [item.rank, item.points])).toEqual([
      [1, 15],
      [2, 10],
      [3, 5],
      [3, 5],
    ]);

    // Opting into the directory shows a member by name.
    await t.showInDirectory(bob);
    const named = await t.leaderboard(alice, "all");
    expect(named.items[0]!.member?.id).toBe(bob.publicId);
    expect(named.items[1]!.member).toBeNull();
    // The school's team shows in the directory, so on the leaderboard too.
    await t.runtime.db.insert(schema.memberships).values({
      id: crypto.randomUUID(),
      publicId: "mbr_gamification_team",
      schoolId: t.world.schoolA.id,
      schoolAccountId: carol.accountId,
      permissions: ["communities:read"],
      createdAt: t.clock.now(),
      updatedAt: t.clock.now(),
    });
    const withTeam = await t.leaderboard(alice, "all");
    expect(withTeam.items[1]!.member?.id).toBe(carol.publicId);

    // A banned member and a muted one drop off; their ledger stays.
    await t.runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "banned" })
      .where(eq(schema.learnerMemberships.schoolAccountId, bob.accountId));
    await t.runtime.db
      .update(schema.learnerMemberships)
      .set({ mutedAt: t.clock.now() })
      .where(eq(schema.learnerMemberships.schoolAccountId, carol.accountId));
    const cleaned = await t.leaderboard(alice, "all");
    expect(cleaned.items.map((item) => item.points)).toEqual([5, 5]);

    // The school's team sees everyone by name.
    const admin = await t.call(
      "GET",
      `/v1/communities/${t.communityId}/leaderboard?period=all&limit=1`,
      t.ownerHeaders,
    );
    expect(admin.status).toBe(200);
    expect(
      (admin.body as { items: Array<{ member: { name: string } }> }).items,
    ).toHaveLength(1);
    expect(
      (admin.body as { items: Array<{ member: { name: string } }> }).items[0]!.member
        .name,
    ).toBeTruthy();
  });

  it("counts a streak of active days in the school's time zone", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const bob = await t.member("bob@example.com");
    const postId = await t.post(bob, { at: "2026-03-01T10:00:00.000Z" });
    // Posts, comments and reactions all count, one per day.
    await t.post(alice, { at: "2026-03-08T10:00:00.000Z" });
    await t.comment(alice, postId, "2026-03-09T10:00:00.000Z");
    t.clock.set("2026-03-10T10:00:00.000Z");
    await t.react(alice, postId);
    t.clock.set(START);
    expect((await t.summary(alice)).streak).toEqual({
      current: 3,
      longest: 3,
      activeToday: false,
    });
    await t.comment(alice, postId, START);
    expect((await t.summary(alice)).streak).toEqual({
      current: 4,
      longest: 4,
      activeToday: true,
    });
    // A day without activity breaks it.
    t.clock.set("2026-03-13T10:00:00.000Z");
    expect((await t.summary(alice)).streak.current).toBe(0);
  });

  it("runs challenges: join, progress, completion bonus and notification", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const challengesPath = `/v1/communities/${t.communityId}/challenges`;
    const bad = await t.call("POST", challengesPath, t.ownerHeaders, {
      title: "Backwards",
      startsAt: "2026-03-12T00:00:00.000Z",
      endsAt: "2026-03-11T00:00:00.000Z",
      goal: "posts",
      goalCount: 1,
    });
    expect(bad.status).toBe(400);
    const created = await t.call("POST", challengesPath, t.ownerHeaders, {
      title: "Share two wins",
      description: "Post your wins this week.",
      startsAt: "2026-03-09T00:00:00.000Z",
      endsAt: "2026-03-16T00:00:00.000Z",
      goal: "posts",
      goalCount: 2,
      spaceId: t.winsId,
      bonusPoints: 20,
    });
    expect(created.status).toBe(201);
    const challenge = created.body as { id: string; spaceName: string; status: string };
    expect(challenge).toMatchObject({ spaceName: "Wins", status: "active" });

    // A post elsewhere doesn't count; one in Wins before joining does.
    await t.post(alice);
    await t.post(alice, { spaceId: t.winsId });
    let mine = (await t.summary(alice)).challenges[0]!;
    expect(mine).toMatchObject({ id: challenge.id, joined: false, progress: 1 });

    const participation = `/v1/learner/communities/${t.communityId}/challenges/${challenge.id}/participation`;
    const joined = await t.call("PUT", participation, alice.headers);
    expect(joined.status).toBe(200);
    expect(joined.body).toMatchObject({ joined: true, progress: 1, completedAt: null });

    await t.post(alice, { spaceId: t.winsId });
    mine = (await t.summary(alice)).challenges[0]!;
    expect(mine.completedAt).not.toBeNull();
    expect(await t.total(alice)).toBe(15 + 20);
    const notifications = await t.runtime.db
      .select()
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.schoolAccountId, alice.accountId),
          eq(schema.notifications.type, "community_challenge_completed"),
        ),
      );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.body).toContain("Share two wins");
    // Another post doesn't complete it twice; a completed challenge can't be left.
    await t.post(alice, { spaceId: t.winsId });
    expect(await t.total(alice)).toBe(20 + 20);
    expect((await t.call("DELETE", participation, alice.headers)).status).toBe(409);

    const listed = await t.call("GET", challengesPath, t.ownerHeaders);
    expect(
      (listed.body as { items: Array<{ participants: number; completions: number }> })
        .items[0],
    ).toMatchObject({ participants: 1, completions: 1 });

    // An ended challenge can't be joined.
    t.clock.set("2026-03-20T00:00:00.000Z");
    const bob = await t.member("bob@example.com");
    const late = await t.call(
      "PUT",
      `/v1/learner/communities/${t.communityId}/challenges/${challenge.id}/participation`,
      bob.headers,
    );
    expect(late.status).toBe(409);

    const removed = await t.call(
      "DELETE",
      `${challengesPath}/${challenge.id}`,
      t.ownerHeaders,
    );
    expect(removed.status).toBe(200);
    // The bonus stays with the member.
    t.clock.set(START);
    expect(await t.total(alice)).toBe(40);
  });

  it("lets members leave a challenge they haven't completed and edits challenges", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const created = await t.call(
      "POST",
      `/v1/communities/${t.communityId}/challenges`,
      t.ownerHeaders,
      {
        title: "Comment five times",
        startsAt: "2026-03-12T00:00:00.000Z",
        endsAt: "2026-03-19T00:00:00.000Z",
        goal: "comments",
        goalCount: 5,
      },
    );
    const id = (created.body as { id: string; status: string }).id;
    expect((created.body as { status: string }).status).toBe("upcoming");
    const participation = `/v1/learner/communities/${t.communityId}/challenges/${id}/participation`;
    expect((await t.call("PUT", participation, alice.headers)).status).toBe(200);
    const left = await t.call("DELETE", participation, alice.headers);
    expect(left.body).toMatchObject({ joined: false });
    const edited = await t.call(
      "PATCH",
      `/v1/communities/${t.communityId}/challenges/${id}`,
      t.ownerHeaders,
      { goalCount: 3, endsAt: "2026-03-11T00:00:00.000Z" },
    );
    expect(edited.status).toBe(400);
    const ok = await t.call(
      "PATCH",
      `/v1/communities/${t.communityId}/challenges/${id}`,
      t.ownerHeaders,
      { goalCount: 3, bonusPoints: 10 },
    );
    expect(ok.body).toMatchObject({ goalCount: 3, bonusPoints: 10, goal: "comments" });
  });

  it("awards going to a community event and takes it back on a change of mind", async () => {
    const t = await setup();
    await t.settings({ enabled: true });
    const alice = await t.member("alice@example.com");
    const event = await t.call("POST", "/v1/events", t.ownerHeaders, {
      title: "Office hours",
      startsAt: "2026-03-20T10:00:00.000Z",
      endsAt: "2026-03-20T11:00:00.000Z",
      timeZone: "UTC",
      audience: "community",
    });
    expect(event.status).toBe(201);
    const eventId = (event.body as { id: string }).id;
    const published = await t.call(
      "POST",
      `/v1/events/${eventId}/publish`,
      t.ownerHeaders,
      {},
    );
    expect(published.status).toBeLessThan(300);
    const rsvp = (response: string) =>
      t.call("PUT", `/v1/learner/events/${eventId}/rsvp`, alice.headers, { response });
    expect((await rsvp("going")).status).toBe(200);
    expect((await rsvp("going")).status).toBe(200);
    expect(await t.total(alice)).toBe(2);
    expect((await rsvp("not_going")).status).toBe(200);
    expect(await t.total(alice)).toBe(0);
  });
});
