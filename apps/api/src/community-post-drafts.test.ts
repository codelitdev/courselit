import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { type Clock, frozenClock } from "@codelitdev/platform";
import { and, eq, sql } from "drizzle-orm";
import { processScheduledCommunityPosts } from "./community-post-drafts.js";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { refuseNewJobs } from "./test-refuse-jobs.js";

type Headers = Record<string, string>;
type Draft = {
  id: string;
  spaceId: string | null;
  status: "draft" | "scheduled";
  scheduledAt: string | null;
  timeZone: string | null;
  repeat: "none" | "weekly";
  failureReason: string | null;
  lastPublishedPostId: string | null;
  title: string;
};

const START = new Date("2026-03-10T00:00:00.000Z");

let runtime: Runtime;
let world: SeededWorld;
let owner: Headers;
let staff: Headers;
let learner: Headers;
let learnerAccountId: string;
let staffAccountId: string;
let communityId: string;
let spaceId: string;

function request(method: string, path: string, headers: Headers, body?: unknown) {
  return dispatch(runtime, { method, path, headers, body });
}

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function doc(text: string) {
  return JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
}

/** The worker, run at a moment of the test's choosing. */
function at(iso: string): Clock {
  return frozenClock(new Date(iso));
}

async function createDraft(title: string, extra: Record<string, unknown> = {}) {
  const response = await request("POST", "/v1/community-post-drafts", owner, {
    spaceId,
    title,
    content: doc(`${title} body`),
    ...extra,
  });
  expect(response.status).toBe(201);
  return response.body as Draft;
}

async function schedule(draftId: string, body: Record<string, unknown>) {
  return request("POST", `/v1/community-post-drafts/${draftId}/schedule`, owner, body);
}

async function postsTitled(title: string) {
  return runtime.db
    .select()
    .from(schema.communityPosts)
    .where(eq(schema.communityPosts.title, title));
}

async function learnerNotifications() {
  // Followers hear about new posts from the worker's queue; run it first.
  await runQueuedNotificationFanouts(runtime.db, runtime.clock);
  return runtime.db
    .select({ type: schema.notifications.type, href: schema.notifications.href })
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolAccountId, learnerAccountId),
        eq(schema.notifications.type, "community_post_created"),
      ),
    );
}

async function feedTitles() {
  const response = await request("GET", "/v1/learner/feed", learner);
  expect(response.status).toBe(200);
  return (response.body as { items: Array<{ title: string }> }).items.map(
    (item) => item.title,
  );
}

beforeAll(async () => {
  const clock = freezeRuntimeClock(START);
  runtime = await createPgliteRuntime({ clock });
  world = await seedWorld(runtime, clock);
  owner = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
  staff = { cookie: world.member.sessionCookie, "x-school-id": world.schoolA.publicId };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  communityId = community!.publicId;
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const plan = await request("POST", `/v1/communities/${communityId}/plans`, owner, {
    name: "Free",
    kind: "free",
    type: "free",
  });
  expect(plan.status).toBe(201);
  const space = await request("POST", "/v1/spaces", owner, {
    name: "Weekly prompts",
    unlocks: [{ entityType: "community" }],
  });
  expect(space.status).toBe(201);
  spaceId = (space.body as { id: string }).id;

  const signedUp = await request(
    "POST",
    "/v1/learner/auth/sign-up",
    {
      "x-school-id": world.schoolA.publicId,
    },
    {
      schoolId: world.schoolA.publicId,
      email: "drafts-reader@example.com",
      password: "learner-password-1",
      name: "Reader",
    },
  );
  expect(signedUp.status).toBe(201);
  learner = { cookie: cookieOf(signedUp), "x-school-id": world.schoolA.publicId };
  const joined = await request(
    "POST",
    `/v1/learner/communities/${communityId}/checkout`,
    { ...learner, "idempotency-key": "join-drafts-reader" },
    { planId: (plan.body as { id: string }).id, joiningReason: "Hello" },
  );
  expect(joined.status).toBe(201);
  const followed = await request(
    "PUT",
    `/v1/learner/spaces/${spaceId}/follow`,
    learner,
  );
  expect(followed.status).toBe(200);
  const [learnerAccount] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.email, "drafts-reader@example.com"));
  learnerAccountId = learnerAccount!.id;
  const [staffAccount] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.userId, world.member.id),
      ),
    );
  staffAccountId = staffAccount!.id;
});

afterAll(async () => {
  await runtime?.close();
});

describe.serial("community post drafts and scheduled posts (#1051)", () => {
  it("keeps drafts and scheduled posts out of feeds, search and notifications", async () => {
    const draft = await createDraft("Secret plan");
    expect(draft).toMatchObject({
      status: "draft",
      spaceId,
      scheduledAt: null,
      repeat: "none",
    });
    // Half-written drafts are fine.
    const empty = await request("POST", "/v1/community-post-drafts", owner, {
      spaceId,
    });
    expect(empty.status).toBe(201);
    const scheduled = await createDraft("Secret scheduled");
    expect(
      (
        await schedule(scheduled.id, {
          scheduledAt: "2026-03-20T09:00:00.000Z",
          timeZone: "Europe/Berlin",
        })
      ).status,
    ).toBe(200);

    expect(await feedTitles()).not.toContain("Secret plan");
    const search = await request("GET", "/v1/learner/feed/search?q=secret", learner);
    expect(search.status).toBe(200);
    expect((search.body as { items: unknown[] }).items).toEqual([]);
    const adminPosts = await request(
      "GET",
      `/v1/communities/${communityId}/posts`,
      owner,
    );
    expect(
      (adminPosts.body as { items: Array<{ title: string }> }).items.map(
        (post) => post.title,
      ),
    ).not.toContain("Secret plan");
    expect(await learnerNotifications()).toEqual([]);
    // Learners can't reach the drafts API.
    const asLearner = await request("GET", "/v1/community-post-drafts", learner);
    expect(asLearner.status).toBeGreaterThanOrEqual(400);

    const listed = await request(
      "GET",
      "/v1/community-post-drafts?status=scheduled",
      owner,
    );
    expect((listed.body as { items: Draft[] }).items.map((item) => item.id)).toEqual([
      scheduled.id,
    ]);

    for (const id of [draft.id, (empty.body as Draft).id, scheduled.id]) {
      expect(
        (await request("DELETE", `/v1/community-post-drafts/${id}`, owner)).status,
      ).toBe(200);
    }
  });

  it("refuses to schedule in the past or without a title and text", async () => {
    const empty = await request("POST", "/v1/community-post-drafts", owner, {
      spaceId,
      title: "No body",
    });
    const id = (empty.body as Draft).id;
    const incomplete = await schedule(id, {
      scheduledAt: "2026-03-20T09:00:00.000Z",
      timeZone: "Europe/Berlin",
    });
    expect(incomplete.status).toBe(400);
    await request("PATCH", `/v1/community-post-drafts/${id}`, owner, {
      content: doc("Now it has text"),
    });
    const past = await schedule(id, {
      scheduledAt: "2026-03-01T09:00:00.000Z",
      timeZone: "Europe/Berlin",
    });
    expect(past.status).toBe(400);
    const badZone = await schedule(id, {
      scheduledAt: "2026-03-20T09:00:00.000Z",
      timeZone: "Mars/Olympus",
    });
    expect(badZone.status).toBe(400);
    const ok = await schedule(id, {
      scheduledAt: "2026-03-20T09:00:00.000Z",
      timeZone: "Europe/Berlin",
    });
    expect(ok.status).toBe(200);
    // A scheduled post can't be emptied.
    const emptied = await request("PATCH", `/v1/community-post-drafts/${id}`, owner, {
      title: "",
    });
    expect(emptied.status).toBe(400);
    const unscheduled = await request(
      "POST",
      `/v1/community-post-drafts/${id}/unschedule`,
      owner,
    );
    expect(unscheduled.status).toBe(200);
    expect(unscheduled.body).toMatchObject({
      status: "draft",
      scheduledAt: null,
      timeZone: null,
    });
    await request("DELETE", `/v1/community-post-drafts/${id}`, owner);
  });

  it("publishes a due post once, then notifies followers", async () => {
    const draft = await createDraft("Monday prompt");
    await schedule(draft.id, {
      scheduledAt: "2026-03-16T08:00:00.000Z",
      timeZone: "Europe/Berlin",
    });

    expect(
      await processScheduledCommunityPosts(runtime.db, at("2026-03-16T07:59:00.000Z")),
    ).toBe(0);
    expect(await postsTitled("Monday prompt")).toEqual([]);

    // Two workers at once: the row lock lets only one publish it.
    const due = at("2026-03-16T08:00:30.000Z");
    const counts = await Promise.all([
      processScheduledCommunityPosts(runtime.db, due),
      processScheduledCommunityPosts(runtime.db, due),
    ]);
    expect(counts[0]! + counts[1]!).toBe(1);
    expect(await processScheduledCommunityPosts(runtime.db, due)).toBe(0);
    const posts = await postsTitled("Monday prompt");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.createdAt.toISOString()).toBe("2026-03-16T08:00:30.000Z");
    const gone = await request("GET", `/v1/community-post-drafts/${draft.id}`, owner);
    expect(gone.status).toBe(404);
    expect(await feedTitles()).toContain("Monday prompt");
    expect(await learnerNotifications()).toEqual([
      {
        type: "community_post_created",
        href: `/dashboard/s/${spaceId}/${posts[0]!.publicId}`,
      },
    ]);
  });

  it("isn't published until its notifications are queued with it", async () => {
    const draft = await createDraft("Announced post");
    await schedule(draft.id, { scheduledAt: "2026-03-17T08:00:00.000Z", timeZone: "UTC" });
    const due = at("2026-03-17T08:00:30.000Z");
    const allowJobs = await refuseNewJobs(runtime.db);
    try {
      await processScheduledCommunityPosts(runtime.db, due).catch(() => undefined);
    } finally {
      await allowJobs();
    }
    expect(await postsTitled("Announced post")).toEqual([]);

    expect(await processScheduledCommunityPosts(runtime.db, due)).toBe(1);
    const [post] = await postsTitled("Announced post");
    expect(await learnerNotifications()).toContainEqual({
      type: "community_post_created",
      href: `/dashboard/s/${spaceId}/${post!.publicId}`,
    });
  });

  it("repeats a weekly post at the same local time across a daylight-saving change", async () => {
    const draft = await createDraft("Weekly check-in");
    // Monday 9:00 in Berlin (UTC+1), the week before clocks go forward.
    const scheduled = await schedule(draft.id, {
      scheduledAt: "2026-03-23T09:00:00+01:00",
      timeZone: "Europe/Berlin",
      repeat: "weekly",
    });
    expect(scheduled.body).toMatchObject({ repeat: "weekly", status: "scheduled" });

    expect(
      await processScheduledCommunityPosts(runtime.db, at("2026-03-23T08:01:00.000Z")),
    ).toBe(1);
    const after = (await request("GET", `/v1/community-post-drafts/${draft.id}`, owner))
      .body as Draft;
    // Still 9:00 in Berlin, now UTC+2.
    expect(after.scheduledAt).toBe("2026-03-30T07:00:00.000Z");
    expect(after.status).toBe("scheduled");
    const posts = await postsTitled("Weekly check-in");
    expect(after.lastPublishedPostId).toBe(posts[0]!.publicId);

    // A worker that was down for weeks publishes once and catches up.
    expect(
      await processScheduledCommunityPosts(runtime.db, at("2026-04-15T00:00:00.000Z")),
    ).toBe(1);
    const later = (await request("GET", `/v1/community-post-drafts/${draft.id}`, owner))
      .body as Draft;
    expect(later.scheduledAt).toBe("2026-04-20T07:00:00.000Z");
    expect(await postsTitled("Weekly check-in")).toHaveLength(2);
    await request("DELETE", `/v1/community-post-drafts/${draft.id}`, owner);
  });

  it("turns a due post back into a draft when its space is gone", async () => {
    const temporary = await request("POST", "/v1/spaces", owner, {
      name: "Temporary",
      unlocks: [{ entityType: "community" }],
    });
    const temporaryId = (temporary.body as { id: string }).id;
    const draft = (
      await request("POST", "/v1/community-post-drafts", owner, {
        spaceId: temporaryId,
        title: "Orphan",
        content: doc("Lost"),
      })
    ).body as Draft;
    await schedule(draft.id, {
      scheduledAt: "2026-04-01T08:00:00.000Z",
      timeZone: "UTC",
    });
    expect(
      (await request("DELETE", `/v1/spaces/${temporaryId}`, owner, {})).status,
    ).toBe(200);

    expect(
      await processScheduledCommunityPosts(runtime.db, at("2026-04-01T08:00:00.000Z")),
    ).toBe(0);
    const reverted = (
      await request("GET", `/v1/community-post-drafts/${draft.id}`, owner)
    ).body as Draft;
    expect(reverted).toMatchObject({
      status: "draft",
      spaceId: null,
      scheduledAt: null,
      failureReason: "space_deleted",
    });
    expect(await postsTitled("Orphan")).toEqual([]);
    await request("DELETE", `/v1/community-post-drafts/${draft.id}`, owner);
  });

  it("hands back a post the database refuses and publishes the ones after it", async () => {
    const broken = await createDraft("Broken picture", {
      content: JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
          {
            type: "image",
            attrs: { src: "https://cdn.example/\0.png", mediaId: "med_\0" },
          },
        ],
      }),
    });
    const next = await createDraft("After the broken one");
    await schedule(broken.id, {
      scheduledAt: "2026-05-01T08:00:00.000Z",
      timeZone: "UTC",
    });
    await schedule(next.id, {
      scheduledAt: "2026-05-01T08:01:00.000Z",
      timeZone: "UTC",
    });

    expect(
      await processScheduledCommunityPosts(runtime.db, at("2026-05-01T08:02:00.000Z")),
    ).toBe(1);
    expect(await postsTitled("After the broken one")).toHaveLength(1);
    expect(await postsTitled("Broken picture")).toEqual([]);
    expect(
      (await request("GET", `/v1/community-post-drafts/${broken.id}`, owner)).body,
    ).toMatchObject({
      status: "draft",
      scheduledAt: null,
      failureReason: "publish_failed",
    });
    await request("DELETE", `/v1/community-post-drafts/${broken.id}`, owner);
  });

  it("keeps a post scheduled after an unexpected error and still publishes the others", async () => {
    const stuck = await createDraft("Stuck for now");
    const next = await createDraft("Not held up");
    await schedule(stuck.id, {
      scheduledAt: "2026-05-02T08:00:00.000Z",
      timeZone: "UTC",
    });
    await schedule(next.id, {
      scheduledAt: "2026-05-02T08:01:00.000Z",
      timeZone: "UTC",
    });
    const due = at("2026-05-02T08:02:00.000Z");
    await runtime.db.execute(sql`
      CREATE FUNCTION refuse_stuck_post() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.title = 'Stuck for now' THEN RAISE EXCEPTION 'temporary'; END IF;
        RETURN NEW;
      END $$`);
    await runtime.db.execute(sql`
      CREATE TRIGGER refuse_stuck_post BEFORE INSERT ON community_posts
      FOR EACH ROW EXECUTE FUNCTION refuse_stuck_post()`);

    // The error still reaches the worker, which reports it.
    expect(processScheduledCommunityPosts(runtime.db, due)).rejects.toThrow();
    await processScheduledCommunityPosts(runtime.db, due).catch(() => undefined);
    expect(await postsTitled("Not held up")).toHaveLength(1);
    expect(
      (await request("GET", `/v1/community-post-drafts/${stuck.id}`, owner)).body,
    ).toMatchObject({ status: "scheduled" });

    await runtime.db.execute(sql`DROP TRIGGER refuse_stuck_post ON community_posts`);
    await runtime.db.execute(sql`DROP FUNCTION refuse_stuck_post()`);
    expect(await processScheduledCommunityPosts(runtime.db, due)).toBe(1);
    expect(await postsTitled("Stuck for now")).toHaveLength(1);
  });

  it("moves drafts with the posts when a space is deleted into another", async () => {
    const old = await request("POST", "/v1/spaces", owner, {
      name: "Old",
      unlocks: [{ entityType: "community" }],
    });
    const oldId = (old.body as { id: string }).id;
    const draft = (
      await request("POST", "/v1/community-post-drafts", owner, {
        spaceId: oldId,
        title: "Moving",
      })
    ).body as Draft;
    const deleted = await request("DELETE", `/v1/spaces/${oldId}`, owner, {
      destinationSpaceId: spaceId,
    });
    expect(deleted.status).toBe(200);
    const moved = (await request("GET", `/v1/community-post-drafts/${draft.id}`, owner))
      .body as Draft;
    expect(moved.spaceId).toBe(spaceId);
    await request("DELETE", `/v1/community-post-drafts/${draft.id}`, owner);
  });

  it("publishes a draft now and removes it", async () => {
    const draft = await createDraft("Right now");
    const before = (await learnerNotifications()).length;
    const published = await request(
      "POST",
      `/v1/community-post-drafts/${draft.id}/publish`,
      owner,
    );
    expect(published.status).toBe(201);
    expect(published.body).toMatchObject({
      title: "Right now",
      spaceId,
      authorKind: "admin",
    });
    expect(
      (await request("GET", `/v1/community-post-drafts/${draft.id}`, owner)).status,
    ).toBe(404);
    expect((await learnerNotifications()).length).toBe(before + 1);
    // Publishing again finds nothing.
    const again = await request(
      "POST",
      `/v1/community-post-drafts/${draft.id}/publish`,
      owner,
    );
    expect(again.status).toBe(404);
    expect(await postsTitled("Right now")).toHaveLength(1);
  });

  it("only lets team members who may post in the space manage its drafts", async () => {
    const draft = await createDraft("Owner's draft");
    const setPermissions = (permissions: string[]) =>
      runtime.db
        .update(schema.memberships)
        .set({ permissions })
        .where(eq(schema.memberships.schoolAccountId, staffAccountId));
    await setPermissions(["communities:read", "communities:write"]);
    expect((await request("GET", "/v1/community-post-drafts", staff)).status).toBe(403);
    expect(
      (
        await request("POST", "/v1/community-post-drafts", staff, {
          spaceId,
          title: "x",
        })
      ).status,
    ).toBe(403);
    // products:write alone covers course discussions, not community spaces.
    await setPermissions(["products:write"]);
    const listed = await request("GET", "/v1/community-post-drafts", staff);
    expect(listed.status).toBe(200);
    expect((listed.body as { items: Draft[] }).items).toEqual([]);
    expect(
      (await request("GET", `/v1/community-post-drafts/${draft.id}`, staff)).status,
    ).toBe(403);
    await setPermissions(["communities:read", "communities:moderate"]);
    expect(
      (await request("GET", `/v1/community-post-drafts/${draft.id}`, staff)).status,
    ).toBe(200);
    await request("DELETE", `/v1/community-post-drafts/${draft.id}`, owner);
  });
});
