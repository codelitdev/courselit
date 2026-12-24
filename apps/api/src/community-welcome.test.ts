import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { communityWelcomeEmail } from "./community-welcome.js";
import * as schema from "./db/schema/index.js";
import { welcomedByThisJoin } from "./purchase-notifications.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { movableClock } from "./test-trial-fixtures.js";

/** Runtimes the tests open, closed after each test. */
const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

type Welcome = {
  communityId: string;
  communityName: string;
  message: string;
  messageSeen: boolean;
  checklistEnabled: boolean;
  checklistDismissed: boolean;
  steps: {
    completeProfile: boolean;
    introduceYourself: boolean;
    firstComment: boolean;
  };
};

async function setUp() {
  const clock = movableClock(new Date("2026-03-10T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const schoolHeader = { "x-school-id": world.schoolA.publicId };
  const adminHeaders = { cookie: world.owner.sessionCookie, ...schoolHeader };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const communityId = community!.publicId;
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${communityId}/plans`,
    headers: adminHeaders,
    body: { name: "Free", kind: "free", type: "free" },
  });
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  const [general] = await runtime.db
    .select({ id: schema.spaces.id, publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(
      and(
        eq(schema.spaces.schoolId, world.schoolA.id),
        eq(schema.spaces.name, "General"),
      ),
    );

  const signUp = async (email: string) => {
    const response = await dispatch(runtime, {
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
    expect(response.status).toBe(201);
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    return {
      account: account!,
      headers: { cookie: learnerCookie(response), ...schoolHeader },
    };
  };
  const join = (headers: Record<string, string>, key: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${communityId}/checkout`,
      headers: { ...headers, "idempotency-key": key },
      body: { planId },
    });
  const setPlan = (lastPlan: { kind: string; plan: string }) =>
    runtime.db
      .update(schema.schools)
      .set({ lastPlan })
      .where(eq(schema.schools.id, world.schoolA.id));
  const leave = (headers: Record<string, string>) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/communities/${communityId}/leave`,
      headers,
      body: {},
    });
  const emailsTo = async (
    to: string,
    kind: "community-welcome" | "community-invite" | "receipt",
  ) =>
    (
      await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.type, "send_system_email"))
    )
      .map(
        (job) =>
          job.payload as {
            to: string;
            subject: string;
            text: string;
            fromName?: string;
            idempotencyKey: string;
          },
      )
      .filter(
        (payload) => payload.to === to && payload.idempotencyKey.startsWith(`${kind}:`),
      );
  const welcomeEmails = (to: string) => emailsTo(to, "community-welcome");
  const receipts = (to: string) => emailsTo(to, "receipt");
  const inviteEmails = (to: string) => emailsTo(to, "community-invite");
  const invite = (email: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/communities/${communityId}/members`,
      headers: adminHeaders,
      body: { email, name: email.split("@")[0], planId },
    });
  const welcomedAt = async (email: string) => {
    const [row] = await runtime.db
      .select({ welcomeEmailSentAt: schema.learnerMemberships.welcomeEmailSentAt })
      .from(schema.learnerMemberships)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
      )
      .where(
        and(
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.entityId, communityId),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    return row?.welcomeEmailSentAt ?? null;
  };
  const setWelcome = (body: Record<string, unknown>, headers = adminHeaders) =>
    dispatch(runtime, {
      method: "PATCH",
      path: `/v1/communities/${communityId}/welcome`,
      headers,
      body,
    });
  const learnerWelcome = async (headers: Record<string, string>) => {
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/communities/${communityId}/welcome`,
      headers,
    });
    return response as { status: number; body: Welcome };
  };
  const updateLearnerWelcome = (headers: Record<string, string>, body: object) =>
    dispatch(runtime, {
      method: "PATCH",
      path: `/v1/learner/communities/${communityId}/welcome`,
      headers,
      body,
    });
  return {
    setPlan,
    runtime,
    world,
    clock,
    adminHeaders,
    communityId,
    general: general!,
    signUp,
    join,
    leave,
    welcomeEmails,
    receipts,
    inviteEmails,
    invite,
    welcomedAt,
    setWelcome,
    learnerWelcome,
    updateLearnerWelcome,
  };
}

describe("welcomedByThisJoin", () => {
  const at = new Date("2026-03-10T00:00:00.000Z");
  const later = new Date("2026-03-10T00:00:01.000Z");
  const join = (over: Partial<Parameters<typeof welcomedByThisJoin>[0]> = {}) =>
    welcomedByThisJoin({
      resourceType: "community",
      amountMinor: 0,
      occurredAt: at,
      membership: { id: "m", createdAt: at, welcomeEmailSentAt: later },
      ...over,
    });
  it("is true only for a free community join welcomed as it happened", () => {
    expect(join()).toBe(true);
    expect(join({ amountMinor: 500 })).toBe(false);
    expect(join({ resourceType: "product" })).toBe(false);
    expect(
      join({ membership: { id: "m", createdAt: at, welcomeEmailSentAt: null } }),
    ).toBe(false);
    expect(
      join({
        occurredAt: later,
        membership: { id: "m", createdAt: at, welcomeEmailSentAt: at },
      }),
    ).toBe(false);
    expect(join({ membership: null })).toBe(false);
  });
});

describe("communityWelcomeEmail", () => {
  it("turns the owner's message into paragraphs in the school's language", () => {
    const email = communityWelcomeEmail({
      communityName: "Pixel Club",
      message: "Hi there!\n\nStart in General.\r\n\r\n  ",
      origin: "https://school.example",
      locale: "de",
    });
    expect(email).toEqual({
      subject: "Willkommen bei Pixel Club",
      paragraphs: ["Hi there!", "Start in General."],
      button: { label: "Zur Community", url: "https://school.example/dashboard" },
      lang: "de",
    });
  });

  it("sends nothing without a message", () => {
    expect(
      communityWelcomeEmail({
        communityName: "Pixel Club",
        message: "  \n\n ",
        origin: "https://school.example",
        locale: "en",
      }),
    ).toBeNull();
  });
});

describe.serial("community welcome flow", () => {
  it("lets the team set the welcome message and checklist, and nobody else", async () => {
    const t = await setUp();
    const read = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/communities/${t.communityId}/welcome`,
      headers: t.adminHeaders,
    });
    expect(read).toMatchObject({
      status: 200,
      body: { communityId: t.communityId, message: "", checklistEnabled: true },
    });
    const saved = await t.setWelcome({
      message: "  Welcome aboard!\n\nSay hi in General.  ",
      checklistEnabled: false,
    });
    expect(saved).toMatchObject({
      status: 200,
      body: {
        message: "Welcome aboard!\n\nSay hi in General.",
        checklistEnabled: false,
      },
    });
    expect((await t.setWelcome({ message: "x".repeat(5_001) })).status).toBe(400);
    const audit = await t.runtime.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "community.welcome_updated"));
    expect(audit).toHaveLength(1);

    const learner = await t.signUp("reader@example.com");
    expect(
      (
        await dispatch(t.runtime, {
          method: "GET",
          path: `/v1/communities/${t.communityId}/welcome`,
          headers: learner.headers,
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it("emails the welcome message once, when a member first joins", async () => {
    const t = await setUp();
    // Without a message nobody is emailed, and the membership isn't marked welcomed.
    const early = await t.signUp("early@example.com");
    expect((await t.join(early.headers, "early-join")).status).toBe(201);
    expect(await t.welcomeEmails("early@example.com")).toHaveLength(0);
    // ...so the free join's receipt is their confirmation.
    expect(await t.receipts("early@example.com")).toHaveLength(1);

    expect(
      (await t.setWelcome({ message: "Welcome aboard!\n\nSay hi in General." })).status,
    ).toBe(200);
    const member = await t.signUp("new@example.com");
    expect((await t.join(member.headers, "new-join")).status).toBe(201);
    const sent = await t.welcomeEmails("new@example.com");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain("Welcome to");
    expect(sent[0]!.text).toContain("Welcome aboard!");
    expect(sent[0]!.text).toContain("Say hi in General.");
    // The welcome is the free join's one email: no "You're in" receipt too (#1117).
    expect(await t.receipts("new@example.com")).toHaveLength(0);

    // Leaving and coming back is not a new welcome, so the rejoin gets the receipt.
    expect((await t.leave(member.headers)).status).toBe(200);
    t.clock.advance(60_000);
    expect((await t.join(member.headers, "new-rejoin")).status).toBe(201);
    expect(await t.welcomeEmails("new@example.com")).toHaveLength(1);
    expect(await t.receipts("new@example.com")).toHaveLength(1);
  });

  it("folds the welcome message into an invited member's invite email (#1052)", async () => {
    const t = await setUp();
    expect(
      (await t.setWelcome({ message: "Welcome aboard!\n\nSay hi in General." })).status,
    ).toBe(200);
    expect((await t.invite("invited@example.com")).status).toBe(201);
    const invites = await t.inviteEmails("invited@example.com");
    expect(invites).toHaveLength(1);
    expect(invites[0]!.text).toContain("Welcome aboard!");
    expect(invites[0]!.text).toContain("Say hi in General.");
    // From the school, never the team member who sent it.
    expect(invites[0]!.fromName).toBe("School A");
    // No second email the same second, and the membership counts as welcomed.
    expect(await t.welcomeEmails("invited@example.com")).toHaveLength(0);
    expect(await t.welcomedAt("invited@example.com")).not.toBeNull();

    // A member who joins on their own still gets the welcome email.
    const joined = await t.signUp("self@example.com");
    expect((await t.join(joined.headers, "self-join")).status).toBe(201);
    expect(await t.welcomeEmails("self@example.com")).toHaveLength(1);
  });

  it("emails a trial school's welcome without links, and a paid school's as written", async () => {
    const t = await setUp();
    const message =
      "Welcome aboard!\n\nRead https://example.com/start first.\n\nwww.example.com";
    expect((await t.setWelcome({ message })).status).toBe(200);
    const member = await t.signUp("trial@example.com");
    expect((await t.join(member.headers, "trial-join")).status).toBe(201);
    expect((await t.invite("trial-invited@example.com")).status).toBe(201);
    for (const [email] of [
      await t.welcomeEmails("trial@example.com"),
      await t.inviteEmails("trial-invited@example.com"),
    ]) {
      expect(email!.text).toContain("Welcome aboard!\n\nRead first.");
      expect(email!.text).not.toContain("example.com/start");
      expect(email!.text).not.toContain("www.example.com");
    }

    await t.setPlan({ kind: "paid", plan: "pro" });
    const paid = await t.signUp("paid@example.com");
    expect((await t.join(paid.headers, "paid-join")).status).toBe(201);
    const [email] = await t.welcomeEmails("paid@example.com");
    expect(email!.text).toContain("Read https://example.com/start first.");
  });

  it("sends a plain invite without a welcome message, or to someone already welcomed", async () => {
    const t = await setUp();
    expect((await t.invite("plain@example.com")).status).toBe(201);
    const [plain] = await t.inviteEmails("plain@example.com");
    expect(plain).toBeDefined();
    expect(await t.welcomeEmails("plain@example.com")).toHaveLength(0);
    // Not marked welcomed: nothing was said.
    expect(await t.welcomedAt("plain@example.com")).toBeNull();

    expect((await t.setWelcome({ message: "Welcome aboard!" })).status).toBe(200);
    // A member welcomed before, who left and is invited back, isn't welcomed again.
    const member = await t.signUp("back@example.com");
    expect((await t.join(member.headers, "back-join")).status).toBe(201);
    expect(await t.welcomeEmails("back@example.com")).toHaveLength(1);
    expect((await t.leave(member.headers)).status).toBe(200);
    expect((await t.invite("back@example.com")).status).toBe(201);
    const [again] = await t.inviteEmails("back@example.com");
    expect(again!.text).not.toContain("Welcome aboard!");
    expect(await t.welcomeEmails("back@example.com")).toHaveLength(1);
  });

  it("shows the message once and tracks the getting-started checklist", async () => {
    const t = await setUp();
    expect((await t.setWelcome({ message: "Welcome aboard!" })).status).toBe(200);
    const outsider = await t.signUp("outsider@example.com");
    expect((await t.learnerWelcome(outsider.headers)).status).toBe(403);

    const member = await t.signUp("member@example.com");
    expect((await t.join(member.headers, "member-join")).status).toBe(201);
    const first = await t.learnerWelcome(member.headers);
    expect(first).toMatchObject({
      status: 200,
      body: {
        communityId: t.communityId,
        message: "Welcome aboard!",
        messageSeen: false,
        checklistEnabled: true,
        checklistDismissed: false,
        steps: {
          completeProfile: false,
          introduceYourself: false,
          firstComment: false,
        },
      },
    });

    // A post introduces them, a comment is their first comment.
    const post = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${t.general.publicId}/posts`,
      headers: member.headers,
      body: { title: "Hi, I'm new", content: "I make tiny games." },
    });
    expect(post.status).toBe(201);
    const postId = (post.body as { id: string }).id;
    expect((await t.learnerWelcome(member.headers)).body.steps).toEqual({
      completeProfile: false,
      introduceYourself: true,
      firstComment: false,
    });
    const comment = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers: member.headers,
      body: { content: "Glad to be here." },
    });
    expect(comment.status).toBe(201);
    // A bio alone isn't a complete profile; a photo and a bio are.
    await t.runtime.db
      .update(schema.schoolAccounts)
      .set({ bio: "Indie dev." })
      .where(eq(schema.schoolAccounts.id, member.account.id));
    expect((await t.learnerWelcome(member.headers)).body.steps.completeProfile).toBe(
      false,
    );
    await t.runtime.db
      .update(schema.schoolAccounts)
      .set({ avatar: { url: "https://cdn.example/me.png" } })
      .where(eq(schema.schoolAccounts.id, member.account.id));
    expect((await t.learnerWelcome(member.headers)).body.steps).toEqual({
      completeProfile: true,
      introduceYourself: true,
      firstComment: true,
    });

    expect(
      (await t.updateLearnerWelcome(member.headers, { messageSeen: false })).status,
    ).toBe(400);
    const seen = await t.updateLearnerWelcome(member.headers, { messageSeen: true });
    expect(seen).toMatchObject({
      status: 200,
      body: { messageSeen: true, checklistDismissed: false },
    });
    const dismissed = await t.updateLearnerWelcome(member.headers, {
      checklistDismissed: true,
    });
    expect(dismissed).toMatchObject({
      status: 200,
      body: { messageSeen: true, checklistDismissed: true },
    });
    expect((await t.learnerWelcome(member.headers)).body).toMatchObject({
      messageSeen: true,
      checklistDismissed: true,
    });
  });

  it("keeps a space's pinned posts on top of that space's feed", async () => {
    const t = await setUp();
    const member = await t.signUp("reader@example.com");
    expect((await t.join(member.headers, "reader-join")).status).toBe(201);
    const ids: string[] = [];
    for (const title of ["Start here", "Second", "Third"]) {
      const created = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/learner/spaces/${t.general.publicId}/posts`,
        headers: member.headers,
        body: { title, content: "Body." },
      });
      expect(created.status).toBe(201);
      ids.push((created.body as { id: string }).id);
    }
    // Give the posts distinct dates, oldest first.
    for (const [index, id] of ids.entries()) {
      await t.runtime.db
        .update(schema.communityPosts)
        .set({
          createdAt: new Date(Date.UTC(2026, 2, 1 + index)),
          lastActivityAt: new Date(Date.UTC(2026, 2, 1 + index)),
        })
        .where(eq(schema.communityPosts.publicId, id));
    }
    await t.runtime.db
      .update(schema.communityPosts)
      .set({ pinned: true })
      .where(eq(schema.communityPosts.publicId, ids[0]!));

    const page = async (cursor?: string) => {
      const params = new URLSearchParams({ spaceId: t.general.publicId, limit: "1" });
      if (cursor) params.set("cursor", cursor);
      const response = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/feed?${params.toString()}`,
        headers: member.headers,
      });
      expect(response.status).toBe(200);
      return response.body as {
        items: Array<{ id: string }>;
        nextCursor: string | null;
      };
    };
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const body = await page(cursor);
      seen.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([ids[0]!, ids[2]!, ids[1]!]);

    // Home, across spaces, keeps pinned posts on top too.
    const home = await dispatch(t.runtime, {
      method: "GET",
      path: "/v1/learner/feed",
      headers: member.headers,
    });
    expect(
      (home.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).toEqual([ids[0]!, ids[2]!, ids[1]!]);
  });
});
