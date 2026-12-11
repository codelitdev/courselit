import { describe, expect, it } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { updateMembership } from "./communities.js";
import * as schema from "./db/schema/index.js";
import { collectLearnerData } from "./learner-data-export.js";
import { upsertLearnerMembership } from "./learner-memberships.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import {
  type AutoFollowMember,
  autoFollowCommunitySpaces,
  autoFollowForMembershipChange,
} from "./space-auto-follow.js";
import { dispatch } from "./test-learner-auth.js";
import type { AppDb } from "./types.js";

type Headers = Record<string, string>;

type Setup = {
  runtime: Runtime;
  world: SeededWorld;
  clock: ReturnType<typeof freezeRuntimeClock>;
  admin: Headers;
  communityId: string;
  freePlanId: string;
  proPlanId: string;
  /** Auto-follow, open to every member. */
  lobby: { publicId: string; id: string };
  /** Open to every member, auto-follow off. */
  quiet: { publicId: string; id: string };
  /** Auto-follow, opened only by the Pro plan. */
  pro: { publicId: string; id: string };
};

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function setUp(options: { autoAccept?: boolean } = {}): Promise<Setup> {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true, autoAcceptMembers: options.autoAccept ?? true })
    .where(eq(schema.communities.id, community!.id));
  const communityId = community!.publicId;
  // Only the spaces made here auto-follow, so the assertions see them alone.
  await runtime.db
    .update(schema.spaces)
    .set({ follow: false })
    .where(eq(schema.spaces.schoolId, world.schoolA.id));
  const plan = async (body: Record<string, unknown>) => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${communityId}/plans`,
      headers: admin,
      body,
    });
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const freePlanId = await plan({ name: "Free", kind: "free", type: "free" });
  const proPlanId = await plan({ name: "Pro", kind: "free", type: "free" });
  const space = async (name: string, follow: boolean, planIds: string[] = []) => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/spaces",
      headers: admin,
      body: {
        name,
        follow,
        unlocks: [{ entityType: "community", entityId: communityId, planIds }],
      },
    });
    expect(response.status).toBe(201);
    const publicId = (response.body as { id: string }).id;
    const [row] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, publicId));
    return { publicId, id: row!.id };
  };
  return {
    runtime,
    world,
    clock,
    admin,
    communityId,
    freePlanId,
    proPlanId,
    lobby: await space("Lobby", true),
    quiet: await space("Quiet corner", false),
    pro: await space("Pro lounge", true, [proPlanId]),
  };
}

async function signUp(setup: Setup, email: string) {
  const response = await dispatch(setup.runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": setup.world.schoolA.publicId },
    body: {
      schoolId: setup.world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: email.split("@")[0],
    },
  });
  expect(response.status).toBe(201);
  const [account] = await setup.runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, (response.body as { id: string }).id));
  return {
    id: account!.id,
    headers: { cookie: cookieOf(response), "x-school-id": setup.world.schoolA.publicId },
  };
}

type Learner = Awaited<ReturnType<typeof signUp>>;

async function join(setup: Setup, learner: Learner, key: string, planId = setup.freePlanId) {
  const response = await dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/learner/communities/${setup.communityId}/checkout`,
    headers: { ...learner.headers, "idempotency-key": key },
    body: { planId, joiningReason: "Hello" },
  });
  expect(response.status).toBe(201);
}

async function followed(setup: Setup, accountId: string): Promise<string[]> {
  const rows = await setup.runtime.db
    .select({ publicId: schema.spaces.publicId })
    .from(schema.spaceFollowers)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.spaceFollowers.spaceId))
    .where(eq(schema.spaceFollowers.schoolAccountId, accountId));
  return rows.map((row) => row.publicId).sort();
}

async function membership(setup: Setup, accountId: string) {
  const [row] = await setup.runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, "community"),
      ),
    );
  return row!;
}

function follow(setup: Setup, learner: Learner, spaceId: string, on: boolean) {
  return dispatch(setup.runtime, {
    method: on ? "PUT" : "DELETE",
    path: `/v1/learner/spaces/${spaceId}/follow`,
    headers: learner.headers,
  });
}

describe("autoFollowForMembershipChange", () => {
  const next = {
    entityType: "community",
    isIncludedInPlan: false,
    status: "active",
    schoolAccountId: "acc",
    paymentPlanId: "pln_pro",
  };

  it("follows when a community membership becomes active", () => {
    expect(autoFollowForMembershipChange(null, next)).toEqual({
      schoolAccountId: "acc",
      paymentPlanId: "pln_pro",
    });
    expect(
      autoFollowForMembershipChange({ status: "pending", paymentPlanId: "pln_pro" }, next),
    ).toEqual({ schoolAccountId: "acc", paymentPlanId: "pln_pro" });
  });

  it("follows only what a plan change adds for an active member", () => {
    expect(
      autoFollowForMembershipChange({ status: "active", paymentPlanId: "pln_free" }, next),
    ).toEqual({ schoolAccountId: "acc", paymentPlanId: "pln_pro", previousActivePlanId: "pln_free" });
    expect(
      autoFollowForMembershipChange({ status: "active", paymentPlanId: "pln_pro" }, next),
    ).toBeNull();
  });

  it("leaves product memberships, plan-included ones and inactive ones alone", () => {
    expect(autoFollowForMembershipChange(null, { ...next, entityType: "product" })).toBeNull();
    expect(autoFollowForMembershipChange(null, { ...next, isIncludedInPlan: true })).toBeNull();
    expect(autoFollowForMembershipChange(null, { ...next, status: "pending" })).toBeNull();
    expect(autoFollowForMembershipChange(null, { ...next, schoolAccountId: null })).toBeNull();
  });
});

describe.serial("auto-follow on join", () => {
  it("follows the spaces with auto-follow that the member's plan opens, shown in the DTO", async () => {
    const setup = await setUp();
    const learner = await signUp(setup, "joiner@example.com");
    expect(await followed(setup, learner.id)).toEqual([]);
    await join(setup, learner, "join-1");
    // Not the space without auto-follow, nor the one only Pro opens.
    expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    const spaces = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/spaces",
      headers: learner.headers,
    });
    const items = (spaces.body as { items: Array<{ id: string; followed?: boolean }> }).items;
    expect(items.find((space) => space.id === setup.lobby.publicId)?.followed).toBe(true);
    expect(items.find((space) => space.id === setup.quiet.publicId)?.followed).toBe(false);
    await setup.runtime.close();
  });

  it("follows when an invitation adds the member", async () => {
    const setup = await setUp();
    const invited = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${setup.communityId}/members`,
      headers: setup.admin,
      body: { email: "invitee@example.com", planId: setup.proPlanId },
    });
    expect(invited.status).toBe(201);
    const [account] = await setup.runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "invitee@example.com"));
    expect(await followed(setup, account!.id)).toEqual(
      [setup.lobby.publicId, setup.pro.publicId].sort(),
    );
    await setup.runtime.close();
  });

  it("follows when staff approve a request, not while it waits", async () => {
    const setup = await setUp({ autoAccept: false });
    const learner = await signUp(setup, "applicant@example.com");
    await join(setup, learner, "request-1");
    expect((await membership(setup, learner.id)).status).toBe("pending");
    expect(await followed(setup, learner.id)).toEqual([]);
    const approved = await dispatch(setup.runtime, {
      method: "PATCH",
      path: `/v1/community-memberships/${(await membership(setup, learner.id)).publicId}`,
      headers: setup.admin,
      body: { status: "active" },
    });
    expect(approved.status).toBe(200);
    expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    await setup.runtime.close();
  });

  it("follows for every member a bulk approval lets in, in one statement", async () => {
    const setup = await setUp({ autoAccept: false });
    const learners: Learner[] = [];
    for (const name of ["a", "b", "c"]) {
      const learner = await signUp(setup, `${name}@bulk.test`);
      await join(setup, learner, `bulk-${name}`);
      learners.push(learner);
    }
    const membershipIds = await Promise.all(
      learners.map(async (learner) => (await membership(setup, learner.id)).publicId),
    );
    // One member is approved alone first, and deferring takes the follow
    // instead of writing it: bulk approval collects them all this way.
    const deferred: AutoFollowMember[] = [];
    const context = {
      tenantId: setup.world.schoolA.id,
      principalId: setup.world.owner.id,
      requestId: "req-defer",
      permissions: new Set(["communities:moderate", "communities:read", "communities:write"]),
    } as unknown as Parameters<typeof updateMembership>[1];
    const single = await updateMembership(
      setup.runtime.db,
      context,
      membershipIds[0]!,
      { status: "active" },
      setup.clock,
      undefined,
      { deferAutoFollow: (member) => deferred.push(member) },
    );
    expect(single.ok).toBe(true);
    expect(deferred).toEqual([{ schoolAccountId: learners[0]!.id, paymentPlanId: setup.freePlanId }]);
    expect(await followed(setup, learners[0]!.id)).toEqual([]);

    const bulk = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${setup.communityId}/members/bulk`,
      headers: setup.admin,
      body: { action: "approve", membershipIds: membershipIds.slice(1) },
    });
    expect(bulk.status).toBe(200);
    expect((bulk.body as { succeeded: number }).succeeded).toBe(2);
    for (const learner of learners.slice(1)) {
      expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    }
    await setup.runtime.close();
  });
});

describe.serial("autoFollowCommunitySpaces", () => {
  it("writes one statement per batch, whatever the number of members", async () => {
    const setup = await setUp();
    const members: AutoFollowMember[] = [];
    for (const name of ["one", "two", "three", "four"]) {
      const learner = await signUp(setup, `${name}@set.test`);
      members.push({ schoolAccountId: learner.id, paymentPlanId: setup.proPlanId });
    }
    let statements = 0;
    const counting = {
      execute: (query: Parameters<AppDb["execute"]>[0]) => {
        statements += 1;
        return setup.runtime.db.execute(query);
      },
    } as Pick<AppDb, "execute">;
    await autoFollowCommunitySpaces(
      counting,
      { schoolId: setup.world.schoolA.id, communityPublicId: setup.communityId, members },
      setup.clock,
    );
    expect(statements).toBe(1);
    const rows = await setup.runtime.db
      .select()
      .from(schema.spaceFollowers)
      .where(
        inArray(
          schema.spaceFollowers.schoolAccountId,
          members.map((member) => member.schoolAccountId),
        ),
      );
    expect(rows).toHaveLength(8);
    // Running it again adds nothing.
    await autoFollowCommunitySpaces(
      counting,
      { schoolId: setup.world.schoolA.id, communityPublicId: setup.communityId, members },
      setup.clock,
    );
    expect(statements).toBe(2);
    expect(
      await setup.runtime.db
        .select()
        .from(schema.spaceFollowers)
        .where(
          inArray(
            schema.spaceFollowers.schoolAccountId,
            members.map((member) => member.schoolAccountId),
          ),
        ),
    ).toHaveLength(8);
    await setup.runtime.close();
  });
});

describe.serial("an unfollow is remembered", () => {
  it("survives leaving and rejoining, until the member follows again", async () => {
    const setup = await setUp();
    const learner = await signUp(setup, "returner@example.com");
    await join(setup, learner, "first-join");
    expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    expect((await follow(setup, learner, setup.lobby.publicId, false)).status).toBe(200);
    expect(await followed(setup, learner.id)).toEqual([]);

    const left = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${setup.communityId}/leave`,
      headers: learner.headers,
      body: {},
    });
    expect(left.status).toBe(200);
    expect((await membership(setup, learner.id)).status).not.toBe("active");
    await join(setup, learner, "rejoin");
    expect((await membership(setup, learner.id)).status).toBe("active");
    expect(await followed(setup, learner.id)).toEqual([]);

    // Following again clears it.
    expect((await follow(setup, learner, setup.lobby.publicId, true)).status).toBe(200);
    expect(
      await setup.runtime.db
        .select()
        .from(schema.spaceUnfollows)
        .where(eq(schema.spaceUnfollows.schoolAccountId, learner.id)),
    ).toEqual([]);
    expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    await setup.runtime.close();
  });

  it("follows a plan-locked space when an upgrade opens it, and only that one", async () => {
    const setup = await setUp();
    const learner = await signUp(setup, "upgrader@example.com");
    await join(setup, learner, "free-join");
    expect(await followed(setup, learner.id)).toEqual([setup.lobby.publicId]);
    // Unfollowing the open space before upgrading: the upgrade doesn't bring it back.
    await follow(setup, learner, setup.lobby.publicId, false);

    const move = (paymentPlanId: string) =>
      upsertLearnerMembership(
        setup.runtime.db,
        {
          schoolId: setup.world.schoolA.id,
          schoolAccountId: learner.id,
          entityType: "community",
          entityId: setup.communityId,
          paymentPlanId,
          status: "active",
        },
        setup.clock,
        { silent: true },
      );
    await move(setup.proPlanId);
    expect(await followed(setup, learner.id)).toEqual([setup.pro.publicId]);

    // Unfollow the Pro space, downgrade, upgrade again: it stays unfollowed.
    expect((await follow(setup, learner, setup.pro.publicId, false)).status).toBe(200);
    await move(setup.freePlanId);
    await move(setup.proPlanId);
    expect(await followed(setup, learner.id)).toEqual([]);
    await setup.runtime.close();
  });

  it("is in the learner's data export", async () => {
    const setup = await setUp();
    const learner = await signUp(setup, "exporter@example.com");
    await join(setup, learner, "export-join");
    await follow(setup, learner, setup.lobby.publicId, false);
    const [account] = await setup.runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, learner.id));
    const data = await collectLearnerData(
      setup.runtime.db,
      { schoolId: setup.world.schoolA.id, account: account!, mail: null },
      setup.clock,
    );
    expect(data.sections.spaceUnfollows).toEqual([
      {
        spaceId: setup.lobby.publicId,
        spaceName: "Lobby",
        unfollowedAt: "2026-03-10T00:00:00.000Z",
      },
    ]);
    expect(data.sections.spaceFollows).toEqual([]);
    await setup.runtime.close();
  });
});
