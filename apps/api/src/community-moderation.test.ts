import { describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { communityEmailDigest } from "./community-moderation.js";
import {
  banInForce,
  muteInForce,
  revokeLearnerMembership,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

const DAY = 24 * 60 * 60 * 1000;

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

type Response = { status: number; body: unknown };
const reason = (response: Response) =>
  (response.body as { details?: { reason?: string } }).details?.reason;

function movableClock(start: string): Clock & { advance(ms: number): void } {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

async function memberAccountId(t: Awaited<ReturnType<typeof setUp>>) {
  const [row] = await t.runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, t.world.schoolA.id),
        eq(schema.schoolAccounts.email, "member@example.com"),
      ),
    );
  return row!.id;
}

async function setUp() {
  const clock = movableClock("2026-03-01T00:00:00.000Z");
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  const world = await seedWorld(runtime, clock);
  const schoolHeader = { "x-school-id": world.schoolA.publicId };
  const ownerHeaders = { cookie: world.owner.sessionCookie, ...schoolHeader };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const [general] = await runtime.db
    .select({ publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(
      and(eq(schema.spaces.schoolId, world.schoolA.id), eq(schema.spaces.name, "General")),
    );
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${community!.publicId}/plans`,
    headers: ownerHeaders,
    body: { name: "Free", kind: "free", type: "free" },
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;

  /** Someone signed in on the learner site, optionally a member, moderator or on the team. */
  const person = async (
    email: string,
    options: { role?: "post" | "moderate" | null; permissions?: string[] } = {},
  ) => {
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: schoolHeader,
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email.split("@")[0],
      },
    });
    expect(signedUp.status).toBe(201);
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    if (options.permissions) {
      await runtime.db.insert(schema.memberships).values({
        id: crypto.randomUUID(),
        publicId: `mem_${crypto.randomUUID()}`,
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        isOwner: false,
        permissions: options.permissions,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    }
    let membershipId: string | null = null;
    if (options.role !== undefined) {
      membershipId = `lrm_${crypto.randomUUID()}`;
      await runtime.db.insert(schema.learnerMemberships).values({
        id: crypto.randomUUID(),
        publicId: membershipId,
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        entityType: "community",
        entityId: community!.publicId,
        paymentPlanId: planId,
        status: "active",
        role: options.role ?? "post",
        isIncludedInPlan: false,
        parentMembershipId: null,
        joiningReason: "",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    }
    return {
      email,
      account: account!,
      membershipId: membershipId!,
      headers: { cookie: learnerCookie(signedUp), ...schoolHeader },
    };
  };

  const membershipRow = async (publicId: string) =>
    (
      await runtime.db
        .select()
        .from(schema.learnerMemberships)
        .where(eq(schema.learnerMemberships.publicId, publicId))
    )[0]!;

  const adminAct = (
    headers: Record<string, string>,
    membershipId: string,
    verb: "ban" | "unban" | "mute" | "unmute" | "remove-content",
    body: Record<string, unknown> = {},
  ) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/community-memberships/${membershipId}/${verb}`,
      headers,
      body,
    });
  const learnerAct = (
    headers: Record<string, string>,
    memberProfileId: string,
    body: Record<string, unknown>,
  ) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/members/${memberProfileId}/moderation`,
      headers,
      body,
    });
  const post = (headers: Record<string, string>, title = "Hello") =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${general!.publicId}/posts`,
      headers,
      body: { title, content: "Some content." },
    });
  const comment = (headers: Record<string, string>, postId: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers,
      body: { content: "A comment." },
    });
  const react = (headers: Record<string, string>, postId: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/reactions`,
      headers,
      body: { entityType: "post", entityId: postId, emoji: "👍" },
    });
  const readPost = (headers: Record<string, string>, postId: string) =>
    dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/community-posts/${postId}`,
      headers,
    });
  const join = (headers: Record<string, string>, key: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/checkout`,
      headers: { ...headers, "idempotency-key": key },
      body: { planId, joiningReason: "" },
    });
  const learnerSpaces = async (headers: Record<string, string>) =>
    (
      (
        await dispatch(runtime, {
          method: "GET",
          path: "/v1/learner/spaces",
          headers,
        })
      ).body as { items: Array<{ id: string }> }
    ).items.map((space) => space.id);

  const [ownerMembership] = await runtime.db
    .select()
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, community!.publicId),
        eq(schema.schoolAccounts.email, "owner@example.com"),
      ),
    );

  return {
    clock,
    provider,
    runtime,
    world,
    community: community!,
    generalId: general!.publicId,
    planId,
    ownerHeaders,
    ownerMembershipId: ownerMembership!.learner_memberships.publicId,
    ownerProfileId: ownerMembership!.school_accounts.publicId,
    person,
    membershipRow,
    adminAct,
    learnerAct,
    post,
    comment,
    react,
    readPost,
    join,
    learnerSpaces,
  };
}

describe("ban and mute state", () => {
  it("reads a ban as in force until its end and a mute until its end", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const later = new Date("2026-03-05T00:00:00.000Z");
    expect(banInForce({ status: "banned", bannedUntil: null }, now)).toBe(true);
    expect(banInForce({ status: "banned", bannedUntil: later }, now)).toBe(true);
    expect(banInForce({ status: "banned", bannedUntil: now }, later)).toBe(false);
    expect(banInForce({ status: "active", bannedUntil: null }, now)).toBe(false);
    expect(muteInForce({ mutedAt: now, mutedUntil: null }, later)).toBe(true);
    expect(muteInForce({ mutedAt: now, mutedUntil: later }, now)).toBe(true);
    expect(muteInForce({ mutedAt: now, mutedUntil: now }, later)).toBe(false);
    expect(muteInForce({ mutedAt: null, mutedUntil: null }, now)).toBe(false);
  });

  it("digests emails per school, ignoring case and spaces", () => {
    expect(communityEmailDigest("s1", " Spam@Example.com ")).toBe(
      communityEmailDigest("s1", "spam@example.com"),
    );
    expect(communityEmailDigest("s1", "spam@example.com")).not.toBe(
      communityEmailDigest("s2", "spam@example.com"),
    );
    expect(communityEmailDigest("s1", "spam@example.com")).not.toContain("spam");
  });
});

describe.serial("community moderation", () => {
  it("lets the owner, team moderators and community moderators act only within their reach", async () => {
    const t = await setUp();
    const learner = await t.person("learner@example.com", { role: "post" });
    const other = await t.person("other@example.com", { role: "post" });
    const moderator = await t.person("mod@example.com", { role: "moderate" });
    const otherModerator = await t.person("mod2@example.com", { role: "moderate" });
    const teamMember = await t.person("team@example.com", {
      role: "post",
      permissions: ["communities:read", "communities:moderate"],
    });
    const plain = await t.person("plain@example.com", { role: "post" });

    // A team member without the moderation permission can't.
    const memberHeaders = {
      cookie: t.world.member.sessionCookie,
      "x-school-id": t.world.schoolA.publicId,
    };
    expect((await t.adminAct(memberHeaders, learner.membershipId, "mute")).status).toBe(403);

    // Nobody acts on the owner, not even a team moderator.
    await t.runtime.db
      .update(schema.memberships)
      .set({ permissions: ["communities:read", "communities:moderate"] })
      .where(
        and(
          eq(schema.memberships.schoolId, t.world.schoolA.id),
          eq(schema.memberships.isOwner, false),
          eq(schema.memberships.schoolAccountId, await memberAccountId(t)),
        ),
      );
    const ownerBan = await t.adminAct(memberHeaders, t.ownerMembershipId, "ban");
    expect(ownerBan.status).toBe(403);
    expect(reason(ownerBan)).toBe("cannot_moderate_owner");

    // A team moderator acts on community moderators and other team members.
    expect((await t.adminAct(memberHeaders, otherModerator.membershipId, "mute")).status).toBe(
      200,
    );
    expect((await t.adminAct(memberHeaders, teamMember.membershipId, "mute")).status).toBe(200);
    // The owner acts on anyone else.
    expect((await t.adminAct(t.ownerHeaders, other.membershipId, "mute")).status).toBe(200);

    // A community moderator acts on plain members only.
    const onLearner = await t.learnerAct(moderator.headers, learner.account.publicId, {
      action: "ban",
      reason: "Spam",
    });
    expect(onLearner.status).toBe(200);
    expect((onLearner.body as { membership: { status: string } }).membership.status).toBe(
      "banned",
    );
    for (const [target, expected] of [
      [teamMember.account.publicId, "cannot_moderate_team_member"],
      [otherModerator.account.publicId, "cannot_moderate_moderator"],
      [t.ownerProfileId, "cannot_moderate_owner"],
    ] as const) {
      const refused = await t.learnerAct(moderator.headers, target, { action: "mute" });
      expect(refused.status).toBe(403);
      expect(reason(refused)).toBe(expected);
    }
    const self = await t.learnerAct(moderator.headers, moderator.account.publicId, {
      action: "mute",
    });
    expect(reason(self)).toBe("cannot_moderate_self");

    // A plain member can't moderate anyone.
    expect(
      (await t.learnerAct(plain.headers, other.account.publicId, { action: "mute" })).status,
    ).toBe(403);
    // A team moderator on the learner site acts like one in the admin app.
    expect(
      (
        await t.learnerAct(teamMember.headers, otherModerator.account.publicId, {
          action: "unmute",
        })
      ).status,
    ).toBe(200);
    await t.runtime.close();
  });

  it("bans a member out of the community and keeps them out of every way back in", async () => {
    const t = await setUp();
    const learner = await t.person("banned@example.com", { role: "post" });
    const created = await t.post(learner.headers);
    expect(created.status).toBe(201);
    const postId = (created.body as { id: string }).id;
    expect(await t.learnerSpaces(learner.headers)).toContain(t.generalId);

    const banned = await t.adminAct(t.ownerHeaders, learner.membershipId, "ban", {
      reason: "Harassment",
    });
    expect(banned.status).toBe(200);
    expect(banned.body).toMatchObject({
      membership: { status: "banned", bannedUntil: null },
      removedPosts: 0,
      billingContinues: false,
    });

    // Access is gone at once.
    expect(await t.learnerSpaces(learner.headers)).not.toContain(t.generalId);
    expect((await t.readPost(learner.headers, postId)).status).toBeGreaterThanOrEqual(403);
    expect((await t.post(learner.headers)).status).toBeGreaterThanOrEqual(403);
    const own = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/learner/communities/${t.community.publicId}`,
      headers: learner.headers,
    });
    expect((own.body as { membership: { status: string } }).membership.status).toBe("banned");

    // No free rejoin, no invite, no status change from the member list.
    const rejoin = await t.join(learner.headers, "rejoin-1");
    expect(rejoin.status).toBe(403);
    expect(reason(rejoin)).toBe("member_banned");
    const invite = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/communities/${t.community.publicId}/members`,
      headers: t.ownerHeaders,
      body: { email: "BANNED@example.com", planId: t.planId },
    });
    expect(invite.status).toBe(409);
    expect(reason(invite)).toBe("member_banned");
    const patched = await dispatch(t.runtime, {
      method: "PATCH",
      path: `/v1/community-memberships/${learner.membershipId}`,
      headers: t.ownerHeaders,
      body: { status: "active" },
    });
    expect(reason(patched)).toBe("member_banned");

    // A payment event (renewal, webhook) can't let them back in either, and a
    // failed renewal doesn't erase the ban: it is what they return to.
    const row = await t.membershipRow(learner.membershipId);
    await upsertLearnerMembership(
      t.runtime.db,
      {
        schoolId: t.world.schoolA.id,
        schoolAccountId: learner.account.id,
        entityType: "community",
        entityId: t.community.publicId,
        status: "active",
        subscriptionId: "sub_renewed",
      },
      t.clock,
    );
    expect(await t.membershipRow(learner.membershipId)).toMatchObject({
      status: "banned",
      statusBeforeBan: "active",
      subscriptionId: "sub_renewed",
    });
    await revokeLearnerMembership(t.runtime.db, row.id, "expired", t.clock, {
      cancelSubscription: false,
    });
    expect(await t.membershipRow(learner.membershipId)).toMatchObject({
      status: "banned",
      statusBeforeBan: "expired",
    });

    // A new account under the same email is turned away too.
    await t.runtime.db
      .delete(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, learner.account.id));
    const again = await t.person("Banned@Example.com");
    const newAccountJoin = await t.join(again.headers, "rejoin-2");
    expect(newAccountJoin.status).toBe(403);
    expect(reason(newAccountJoin)).toBe("member_banned");
    await t.runtime.close();
  });

  it("ends a suspension on its own and lets the member back in", async () => {
    const t = await setUp();
    const learner = await t.person("suspended@example.com", { role: "post" });
    const suspended = await t.adminAct(t.ownerHeaders, learner.membershipId, "ban", {
      days: 3,
      reason: "Cool off",
    });
    expect(suspended.status).toBe(200);
    expect(suspended.body).toMatchObject({
      membership: { status: "banned", bannedUntil: "2026-03-04T00:00:00.000Z" },
    });
    expect(await t.learnerSpaces(learner.headers)).not.toContain(t.generalId);
    expect(reason(await t.join(learner.headers, "early"))).toBe("member_banned");

    t.clock.advance(3 * DAY + 1);
    expect(await t.learnerSpaces(learner.headers)).toContain(t.generalId);
    expect(await t.membershipRow(learner.membershipId)).toMatchObject({
      status: "active",
      bannedUntil: null,
      statusBeforeBan: null,
    });
    expect((await t.post(learner.headers)).status).toBe(201);
    // The email ban ended with it.
    const emailBans = await t.runtime.db.select().from(schema.communityEmailBans);
    expect(emailBans).toHaveLength(0);
    await t.runtime.close();
  });

  it("mutes a member: they read but can't post, comment or react until unmuted", async () => {
    const t = await setUp();
    const author = await t.person("author@example.com", { role: "post" });
    const learner = await t.person("muted@example.com", { role: "post" });
    const postId = ((await t.post(author.headers)).body as { id: string }).id;

    const mutedResult = await t.adminAct(t.ownerHeaders, learner.membershipId, "mute", {
      reason: "Flooding",
    });
    expect(mutedResult.body).toMatchObject({
      membership: { status: "active", muted: true, mutedUntil: null },
    });
    expect((await t.readPost(learner.headers, postId)).status).toBe(200);
    expect(await t.learnerSpaces(learner.headers)).toContain(t.generalId);
    for (const attempt of [
      await t.post(learner.headers),
      await t.comment(learner.headers, postId),
      await t.react(learner.headers, postId),
    ]) {
      expect(attempt.status).toBe(403);
      expect(reason(attempt)).toBe("community_member_muted");
    }

    expect((await t.adminAct(t.ownerHeaders, learner.membershipId, "unmute")).status).toBe(200);
    expect((await t.comment(learner.headers, postId)).status).toBe(201);
    expect((await t.react(learner.headers, postId)).status).toBe(200);
    const notMuted = await t.adminAct(t.ownerHeaders, learner.membershipId, "unmute");
    expect(reason(notMuted)).toBe("member_not_muted");

    // A timed mute ends on its own.
    await t.adminAct(t.ownerHeaders, learner.membershipId, "mute", { days: 1 });
    expect((await t.post(learner.headers)).status).toBe(403);
    t.clock.advance(DAY + 1);
    expect((await t.post(learner.headers)).status).toBe(201);
    await t.runtime.close();
  });

  it("removes all of a member's posts and comments in one action", async () => {
    const t = await setUp();
    const author = await t.person("author@example.com", { role: "post" });
    const spammer = await t.person("spammer@example.com", { role: "post" });
    const keep = ((await t.post(author.headers, "Keep")).body as { id: string }).id;
    const spamA = ((await t.post(spammer.headers, "Spam A")).body as { id: string }).id;
    await t.post(spammer.headers, "Spam B");
    expect((await t.comment(spammer.headers, keep)).status).toBe(201);
    // Someone else's reply under the spam goes with it, as deleting the post does.
    expect((await t.comment(author.headers, spamA)).status).toBe(201);
    const before = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/communities/${t.community.publicId}`,
      headers: t.ownerHeaders,
    });
    const postsBefore = (before.body as { postsCount: number }).postsCount;

    const removed = await t.adminAct(t.ownerHeaders, spammer.membershipId, "remove-content", {
      reason: "Spam",
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ removedPosts: 2, removedComments: 2 });
    const after = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/communities/${t.community.publicId}`,
      headers: t.ownerHeaders,
    });
    expect((after.body as { postsCount: number }).postsCount).toBe(postsBefore - 2);
    expect((await t.readPost(author.headers, keep)).status).toBe(200);
    expect((await t.readPost(author.headers, spamA)).status).toBe(404);
    const live = await t.runtime.db
      .select({ id: schema.communityComments.id })
      .from(schema.communityComments)
      .where(eq(schema.communityComments.schoolAccountId, spammer.account.id));
    expect(live).toHaveLength(1);
    const [deleted] = await t.runtime.db
      .select({ deletedAt: schema.communityComments.deletedAt })
      .from(schema.communityComments)
      .where(eq(schema.communityComments.schoolAccountId, spammer.account.id));
    expect(deleted!.deletedAt).not.toBeNull();
    // The member stays a member: only their content went.
    expect((await t.membershipRow(spammer.membershipId)).status).toBe("active");

    // Banning can take the content with it in the same action.
    await t.post(spammer.headers, "Spam C");
    const banned = await t.adminAct(t.ownerHeaders, spammer.membershipId, "ban", {
      removeContent: true,
    });
    expect(banned.body).toMatchObject({ removedPosts: 1, membership: { status: "banned" } });
    await t.runtime.close();
  });

  it("records who did what, when, why and until when, and lifts bans back to where they were", async () => {
    const t = await setUp();
    const learner = await t.person("history@example.com", { role: "post" });
    const moderator = await t.person("mod@example.com", { role: "moderate" });
    const muted = await t.adminAct(t.ownerHeaders, learner.membershipId, "mute", {
      days: 2,
      reason: "Rude",
    });
    expect(muted.status).toBe(200);
    t.clock.advance(1_000);
    const suspended = await t.learnerAct(moderator.headers, learner.account.publicId, {
      action: "ban",
      days: 7,
      reason: "Again",
    });
    expect(suspended.status).toBe(200);
    t.clock.advance(1_000);
    expect(
      (await t.adminAct(t.ownerHeaders, learner.membershipId, "unban", { reason: "Appeal" }))
        .status,
    ).toBe(200);
    expect(await t.membershipRow(learner.membershipId)).toMatchObject({
      status: "active",
      bannedUntil: null,
    });
    expect(reason(await t.adminAct(t.ownerHeaders, learner.membershipId, "unban"))).toBe(
      "member_not_banned",
    );
    // The email ban is lifted with it, so they can join again.
    expect(await t.runtime.db.select().from(schema.communityEmailBans)).toHaveLength(0);

    const history = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/community-memberships/${learner.membershipId}/moderation`,
      headers: t.ownerHeaders,
    });
    expect(history.status).toBe(200);
    expect((history.body as { items: unknown[] }).items).toMatchObject([
      { action: "unbanned", reason: "Appeal", actor: { kind: "admin" } },
      {
        action: "suspended",
        reason: "Again",
        expiresAt: "2026-03-08T00:00:01.000Z",
        actor: { kind: "moderator", name: "mod" },
      },
      { action: "muted", reason: "Rude", expiresAt: "2026-03-03T00:00:00.000Z" },
    ]);
    const audit = await t.runtime.db
      .select({ action: schema.auditEvents.action, actorId: schema.auditEvents.actorId })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.resourceId, learner.membershipId));
    expect(audit.map((row) => row.action).sort()).toEqual([
      "community.member_muted",
      "community.member_suspended",
      "community.member_unbanned",
    ]);
    expect(audit.find((row) => row.action === "community.member_suspended")?.actorId).toBe(
      moderator.account.publicId,
    );
    // Only the team reads the history.
    const memberHeaders = {
      cookie: t.world.member.sessionCookie,
      "x-school-id": t.world.schoolA.publicId,
    };
    expect(
      (
        await dispatch(t.runtime, {
          method: "GET",
          path: `/v1/community-memberships/${learner.membershipId}/moderation`,
          headers: memberHeaders,
        })
      ).status,
    ).toBe(403);
    await t.runtime.close();
  });

  it("never touches billing", async () => {
    const t = await setUp();
    const learner = await t.person("subscriber@example.com", { role: "post" });
    await t.runtime.db
      .update(schema.learnerMemberships)
      .set({ subscriptionId: "sub_keep", subscriptionMethod: "stripe" })
      .where(eq(schema.learnerMemberships.publicId, learner.membershipId));
    for (const [verb, body] of [
      ["ban", { days: 2 }],
      ["unban", {}],
      ["ban", { removeContent: true }],
      ["mute", {}],
      ["unmute", {}],
      ["unban", {}],
    ] as const) {
      expect((await t.adminAct(t.ownerHeaders, learner.membershipId, verb, body)).status).toBe(
        200,
      );
    }
    expect(t.provider.cancelledSubscriptions).toEqual([]);
    expect(await t.membershipRow(learner.membershipId)).toMatchObject({
      status: "active",
      subscriptionId: "sub_keep",
      subscriptionMethod: "stripe",
    });
    await t.runtime.close();
  });
});
