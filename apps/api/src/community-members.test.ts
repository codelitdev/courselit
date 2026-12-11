import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { communityMembersCsv, formatMemberTotalPaid } from "./communities.js";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

type Member = {
  id: string;
  status: string;
  member: { name: string; email: string | null } | null;
  lastSeenAt?: string | null;
  postsCount?: number;
  totalPaid?: Array<{ currency: string; amountMinor: number }>;
};

type Setup = {
  runtime: Runtime;
  world: SeededWorld;
  adminHeaders: Record<string, string>;
  community: typeof schema.communities.$inferSelect;
  planInternalId: string;
};

const APPLICANTS = [
  { name: "Alice Archer", email: "alice@studio.test" },
  { name: "Bob Builder", email: "bob@studio.test" },
  { name: "Carol Cook", email: "carol@sample.org" },
];

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

/** A community that approves its members, a free plan, and three applicants. */
async function setUp(): Promise<Setup> {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  expect(
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/communities/${community!.publicId}`,
      headers: adminHeaders,
      body: { autoAcceptMembers: false },
    }),
  ).toMatchObject({ status: 200 });
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${community!.publicId}/plans`,
    headers: adminHeaders,
    body: { name: "Free access", kind: "free", type: "free" },
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  for (const applicant of APPLICANTS) {
    const signUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: applicant.email,
        password: "learner-password-1",
        name: applicant.name,
      },
    });
    const join = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/checkout`,
      headers: {
        cookie: learnerCookie(signUp),
        "x-school-id": world.schoolA.publicId,
        "idempotency-key": `join-${applicant.email}`,
      },
      body: { planId, joiningReason: "I like this" },
    });
    expect(join.status).toBe(201);
  }
  const [planRow] = await runtime.db
    .select({ id: schema.storefrontPlans.id })
    .from(schema.storefrontPlans)
    .where(eq(schema.storefrontPlans.publicId, planId));
  return {
    runtime,
    world,
    adminHeaders,
    community: community!,
    planInternalId: planRow!.id,
  };
}

async function listMembers(setup: Setup, params: Record<string, string> = {}) {
  const query = new URLSearchParams(params).toString();
  const response = await dispatch(setup.runtime, {
    method: "GET",
    path: `/v1/communities/${setup.community.publicId}/members${query ? `?${query}` : ""}`,
    headers: setup.adminHeaders,
  });
  expect(response.status).toBe(200);
  return response.body as { items: Member[]; nextCursor: string | null };
}

async function accountId(setup: Setup, email: string) {
  const [row] = await setup.runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, setup.world.schoolA.id),
        eq(schema.schoolAccounts.email, email),
      ),
    );
  return row!.id;
}

async function membershipId(setup: Setup, email: string) {
  const items = (await listMembers(setup, { search: email })).items;
  return items.find((item) => item.member?.email === email)!.id;
}

function bulk(
  setup: Setup,
  body: Record<string, unknown>,
  headers = setup.adminHeaders,
) {
  return dispatch(setup.runtime, {
    method: "POST",
    path: `/v1/communities/${setup.community.publicId}/members/bulk`,
    headers,
    body,
  });
}

/** A payment of `amountMinor` for the community, `refundedMinor` of it given back. */
async function recordPayment(
  setup: Setup,
  schoolAccountId: string,
  key: string,
  amountMinor: number,
  refundedMinor: number,
) {
  const now = new Date("2026-03-11T00:00:00.000Z");
  const checkoutId = uuidv7();
  await setup.runtime.db.insert(schema.communityCheckoutAttempts).values({
    id: checkoutId,
    publicId: `chk_${key}`,
    schoolId: setup.world.schoolA.id,
    schoolAccountId,
    communityId: setup.community.id,
    planId: setup.planInternalId,
    provider: "stripe",
    idempotencyKey: `payment-${key}`,
    status: "paid",
    currency: "USD",
    amountMinor,
    createdAt: now,
    updatedAt: now,
  });
  await setup.runtime.db.insert(schema.communityPayments).values({
    id: uuidv7(),
    publicId: `pay_${key}`,
    checkoutId,
    providerPaymentId: `pi_${key}`,
    kind: "one_time",
    status: refundedMinor >= amountMinor ? "refunded" : "succeeded",
    currency: "USD",
    amountMinor,
    refundedAmountMinor: refundedMinor,
    occurredAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

describe.serial("community members table", () => {
  it("searches members by name or email, with paging and the status filter", async () => {
    const setup = await setUp();
    const all = await listMembers(setup);
    expect(all.items.map((item) => item.member?.email).sort()).toEqual(
      // The school owner moderates the community, so they are a member too.
      [
        ...APPLICANTS.map((applicant) => applicant.email),
        setup.world.owner.email,
      ].sort(),
    );

    // Case-insensitive, on the name...
    expect(
      (await listMembers(setup, { search: "aLiCe" })).items.map(
        (item) => item.member?.email,
      ),
    ).toEqual(["alice@studio.test"]);
    // ...and on the email.
    expect(
      (await listMembers(setup, { search: "SAMPLE.ORG" })).items.map(
        (item) => item.member?.name,
      ),
    ).toEqual(["Carol Cook"]);
    // LIKE wildcards are matched literally.
    expect((await listMembers(setup, { search: "%" })).items).toEqual([]);

    // Paging keeps the search.
    const first = await listMembers(setup, { search: "studio.test", limit: "1" });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await listMembers(setup, {
      search: "studio.test",
      limit: "1",
      cursor: first.nextCursor!,
    });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(
      [...first.items, ...second.items].map((item) => item.member?.email).sort(),
    ).toEqual(["alice@studio.test", "bob@studio.test"]);

    // Search and status filter together.
    const alice = await membershipId(setup, "alice@studio.test");
    expect(
      await dispatch(setup.runtime, {
        method: "PATCH",
        path: `/v1/community-memberships/${alice}`,
        headers: setup.adminHeaders,
        body: { status: "active" },
      }),
    ).toMatchObject({ status: 200 });
    expect(
      (await listMembers(setup, { search: "studio.test", status: "active" })).items.map(
        (item) => item.member?.email,
      ),
    ).toEqual(["alice@studio.test"]);
    expect(
      (
        await listMembers(setup, { search: "studio.test", status: "pending" })
      ).items.map((item) => item.member?.email),
    ).toEqual(["bob@studio.test"]);
  });

  it("shows last seen, posts and total paid, and exports them as CSV", async () => {
    const setup = await setUp();
    const aliceAccount = await accountId(setup, "alice@studio.test");
    const bobAccount = await accountId(setup, "bob@studio.test");
    await setup.runtime.db
      .update(schema.schoolAccounts)
      .set({ lastActiveAt: new Date("2026-03-10T08:00:00.000Z") })
      .where(eq(schema.schoolAccounts.id, bobAccount));
    await setup.runtime.db
      .update(schema.schoolAccounts)
      .set({ lastActiveAt: new Date("2026-03-10T09:00:00.000Z") })
      .where(eq(schema.schoolAccounts.id, aliceAccount));
    // Alice posted twice since; a deleted post doesn't count.
    for (const [key, createdAt, deletedAt] of [
      ["one", "2026-03-11T10:00:00.000Z", null],
      ["two", "2026-03-12T10:00:00.000Z", null],
      ["gone", "2026-03-13T10:00:00.000Z", "2026-03-13T11:00:00.000Z"],
    ] as const) {
      await setup.runtime.db.insert(schema.communityPosts).values({
        id: uuidv7(),
        publicId: `post_${key}`,
        schoolId: setup.world.schoolA.id,
        communityId: setup.community.id,
        schoolAccountId: aliceAccount,
        title: `Post ${key}`,
        content: "Hello",
        createdAt: new Date(createdAt),
        updatedAt: new Date(createdAt),
        deletedAt: deletedAt ? new Date(deletedAt) : null,
      });
    }
    // Bob paid 15.00 and got 5.00 back; a fully refunded payment nets nothing.
    await recordPayment(setup, bobAccount, "first", 1500, 500);
    await recordPayment(setup, bobAccount, "second", 1000, 1000);

    const members = (await listMembers(setup)).items;
    const byEmail = new Map(members.map((item) => [item.member?.email, item]));
    expect(byEmail.get("alice@studio.test")).toMatchObject({
      postsCount: 2,
      lastSeenAt: "2026-03-12T10:00:00.000Z",
      totalPaid: [],
    });
    expect(byEmail.get("bob@studio.test")).toMatchObject({
      postsCount: 0,
      lastSeenAt: "2026-03-10T08:00:00.000Z",
      totalPaid: [{ currency: "USD", amountMinor: 1000 }],
    });

    const exported = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/communities/${setup.community.publicId}/members/export?search=studio.test`,
      headers: setup.adminHeaders,
    });
    expect(exported.status).toBe(200);
    const file = exported.body as {
      fileName: string;
      contentType: string;
      csv: string;
      rowCount: number;
      truncated: boolean;
    };
    expect(file).toMatchObject({
      contentType: "text/csv",
      rowCount: 2,
      truncated: false,
    });
    expect(file.fileName).toEndWith("-members-2026-03-10.csv");
    const lines = file.csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe(
      "Name,Email,Status,Role,Plan,Joined,Last seen,Posts,Total paid",
    );
    expect(lines).toHaveLength(3);
    expect(lines).toContain(
      "Alice Archer,alice@studio.test,Waiting,member,Free access,2026-03-10T00:00:00.000Z,2026-03-12T10:00:00.000Z,2,",
    );
    expect(lines).toContain(
      "Bob Builder,bob@studio.test,Waiting,member,Free access,2026-03-10T00:00:00.000Z,2026-03-10T08:00:00.000Z,0,USD 10.00",
    );

    // Staff without community access can't export.
    const outsider = await dispatch(setup.runtime, {
      method: "GET",
      path: `/v1/communities/${setup.community.publicId}/members/export`,
      headers: {
        cookie: setup.world.outsider.sessionCookie,
        "x-school-id": setup.world.schoolA.publicId,
      },
    });
    expect(outsider.status).toBeGreaterThanOrEqual(400);
  });

  it("approves, rejects and removes members in bulk, one result each", async () => {
    const setup = await setUp();
    const alice = await membershipId(setup, "alice@studio.test");
    const bob = await membershipId(setup, "bob@studio.test");
    const carol = await membershipId(setup, "carol@sample.org");

    // A team member who can't moderate the community is refused outright.
    const refused = await bulk(
      setup,
      { action: "approve", membershipIds: [alice] },
      {
        cookie: setup.world.member.sessionCookie,
        "x-school-id": setup.world.schoolA.publicId,
      },
    );
    expect(refused.status).toBe(403);
    expect((await listMembers(setup, { status: "pending" })).items).toHaveLength(3);

    // Rejecting and removing need a reason.
    expect(
      (await bulk(setup, { action: "reject", membershipIds: [carol] })).status,
    ).toBe(400);

    const approved = await bulk(setup, {
      action: "approve",
      membershipIds: [alice, bob, "lm_missing"],
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      succeeded: 2,
      failed: 1,
      results: [
        { membershipId: alice, ok: true, membership: { status: "active" } },
        { membershipId: bob, ok: true, membership: { status: "active" } },
        { membershipId: "lm_missing", ok: false, error: { code: "not_found" } },
      ],
    });

    // Approving again is refused per member, without touching the others.
    const again = await bulk(setup, {
      action: "approve",
      membershipIds: [alice, carol],
    });
    expect(again.body).toMatchObject({
      succeeded: 1,
      failed: 1,
      results: [
        {
          membershipId: alice,
          ok: false,
          error: { code: "conflict", details: { reason: "membership_not_pending" } },
        },
        { membershipId: carol, ok: true },
      ],
    });

    const removed = await bulk(setup, {
      action: "remove",
      membershipIds: [bob],
      rejectionReason: "Spam",
    });
    expect(removed.body).toMatchObject({
      succeeded: 1,
      failed: 0,
      results: [
        {
          membershipId: bob,
          ok: true,
          membership: { status: "rejected", rejectionReason: "Spam" },
        },
      ],
    });
    expect(
      (await listMembers(setup, { status: "active" })).items
        .map((item) => item.member?.email)
        .sort(),
    ).toEqual(["alice@studio.test", "carol@sample.org", setup.world.owner.email]);

    // Each member's change is the single update, but their notices go out
    // together from one fan-out job on the worker's queue.
    const queued = await setup.runtime.db
      .select({ payload: schema.integrationOutboxJobs.payload })
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "notification_fanout"));
    expect(queued.length).toBeGreaterThan(0);
    for (const job of queued) {
      expect((job.payload as { kind: string }).kind).toBe("learner_notifications");
    }
    expect(await runQueuedNotificationFanouts(setup.runtime.db, setup.runtime.clock)).toBe(
      queued.length,
    );
    const notifications = await setup.runtime.db
      .select({ type: schema.notifications.type })
      .from(schema.notifications)
      .where(eq(schema.notifications.type, "community_membership_granted"));
    expect(notifications).toHaveLength(3);
  });

  it("counts members per status on the first page, for the search", async () => {
    const setup = await setUp();
    const first = (await listMembers(setup, { limit: "1" })) as {
      statusCounts?: Record<string, number>;
      nextCursor: string | null;
    };
    expect(first.statusCounts).toMatchObject({ pending: 3, active: 1, rejected: 0 });
    const searched = (await listMembers(setup, { search: "studio.test" })) as {
      statusCounts?: Record<string, number>;
    };
    expect(searched.statusCounts).toMatchObject({ pending: 2, active: 0 });
    // Later pages leave the counts out.
    const second = (await listMembers(setup, {
      limit: "1",
      cursor: first.nextCursor!,
    })) as { statusCounts?: unknown };
    expect(second.statusCounts).toBeUndefined();
  });

  it("acts on every member matching the filters, a page at a time", async () => {
    const setup = await setUp();
    // Exactly one of membershipIds and match.
    expect((await bulk(setup, { action: "approve" })).status).toBe(400);
    expect(
      (
        await bulk(setup, {
          action: "approve",
          membershipIds: ["lm_x"],
          match: { status: "pending" },
        })
      ).status,
    ).toBe(400);

    // The filter's status must be the one the action applies to.
    const mismatch = await bulk(setup, { action: "approve", match: { status: "active" } });
    expect(mismatch.body).toMatchObject({ succeeded: 0, failed: 0, nextCursor: null });

    // The search narrows it: only the two studio.test applicants are approved.
    const approved = await bulk(setup, {
      action: "approve",
      match: { status: "pending", search: "studio.test" },
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ succeeded: 2, failed: 0, nextCursor: null });
    expect(
      (await listMembers(setup, { status: "pending" })).items.map(
        (item) => item.member?.email,
      ),
    ).toEqual(["carol@sample.org"]);

    // Removing "all" active members leaves the school owner alone.
    const removed = await bulk(setup, {
      action: "remove",
      match: {},
      rejectionReason: "Closing the group",
    });
    expect(removed.body).toMatchObject({ succeeded: 2, failed: 0, nextCursor: null });
    expect(
      (await listMembers(setup, { status: "active" })).items.map(
        (item) => item.member?.email,
      ),
    ).toEqual([setup.world.owner.email]);
  });
});

describe("community members CSV", () => {
  it("formats totals per currency and keeps the header for an empty list", () => {
    expect(
      formatMemberTotalPaid([
        { currency: "EUR", amountMinor: 500 },
        { currency: "jpy", amountMinor: 1200 },
      ]),
    ).toBe("EUR 5.00; JPY 1200");
    expect(communityMembersCsv([], new Map())).toBe(
      "Name,Email,Status,Role,Plan,Joined,Last seen,Posts,Total paid\r\n",
    );
  });
});
