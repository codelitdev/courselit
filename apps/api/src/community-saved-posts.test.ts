import { afterEach, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import {
  decodeSavedPostsCursor,
  encodeSavedPostsCursor,
} from "./community-saved-posts.js";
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

type SavedItem = { id: string; title: string; saved: boolean; savedAt: string };
type SavedPage = { items: SavedItem[]; nextCursor: string | null };
type Who = { headers: Record<string, string> };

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

async function setup() {
  const clock = settableClock("2026-03-01T00:00:00.000Z");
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
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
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
      name: "Showcase",
      whoCanPost: "members",
      unlocks: [{ entityType: "community", planIds: [] }],
    },
  });
  const showcaseId = (created.body as { id: string }).id;

  let memberships = 0;
  const signUpMember = async (email: string) => {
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
      id: `99999999-9999-4999-8998-${String(memberships).padStart(12, "0")}`,
      publicId: `lrm_saved_posts_${memberships}`,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: community!.publicId,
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
      headers: { cookie: learnerCookie(signedUp), "x-school-id": world.schoolA.publicId },
    };
  };
  const alice = await signUpMember("alice@example.com");
  const bob = await signUpMember("bob@example.com");

  const post = async (
    who: { headers: Record<string, string> },
    title: string,
    at: string,
    spaceId = generalId,
  ) => {
    clock.set(at);
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${spaceId}/posts`,
      headers: who.headers,
      body: { title, content: "Body" },
    });
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const comment = async (
    who: { headers: Record<string, string> },
    postId: string,
    at: string,
  ) => {
    clock.set(at);
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/community-posts/${postId}/comments`,
      headers: who.headers,
      body: { content: "A comment" },
    });
    expect(response.status).toBe(201);
  };
  const save = (who: Who, postId: string, at?: string) => {
    if (at) clock.set(at);
    return dispatch(runtime, {
      method: "PUT",
      path: `/v1/learner/community-posts/${postId}/save`,
      headers: who.headers,
    });
  };
  const unsave = (who: Who, postId: string) =>
    dispatch(runtime, {
      method: "DELETE",
      path: `/v1/learner/community-posts/${postId}/save`,
      headers: who.headers,
    });
  const savedPage = async (who: Who, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/saved-posts${query ? `?${query}` : ""}`,
      headers: who.headers,
    });
    expect(response.status).toBe(200);
    return response.body as SavedPage;
  };
  const spaceInternalId = async (publicId: string) => {
    const [row] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, publicId));
    return row!.id;
  };
  return {
    runtime,
    clock,
    generalId,
    showcaseId,
    alice,
    bob,
    post,
    save,
    unsave,
    savedPage,
    spaceInternalId,
  };
}

describe("saved posts cursor", () => {
  it("round-trips and refuses a malformed one", () => {
    const cursor = {
      savedAt: new Date("2026-03-01T00:00:00.000Z"),
      id: "01890000-0000-7000-8000-000000000001",
    };
    expect(decodeSavedPostsCursor(encodeSavedPostsCursor(cursor))).toEqual(cursor);
    expect(decodeSavedPostsCursor("not-a-cursor")).toBeNull();
    expect(
      decodeSavedPostsCursor(Buffer.from(JSON.stringify({ a: "x", i: "y" })).toString("base64url")),
    ).toBeNull();
  });
});

describe.serial("saved posts (#1050)", () => {
  it("lists saved posts newest saved first, a page at a time, and marks posts saved", async () => {
    const t = await setup();
    const first = await t.post(t.bob, "First", "2026-03-01T01:00:00.000Z");
    const second = await t.post(t.bob, "Second", "2026-03-01T02:00:00.000Z");
    const third = await t.post(t.alice, "Third", "2026-03-01T03:00:00.000Z");

    expect((await t.save(t.alice, second, "2026-03-02T01:00:00.000Z")).body).toEqual({
      saved: true,
    });
    expect((await t.save(t.alice, first, "2026-03-02T02:00:00.000Z")).status).toBe(200);
    expect((await t.save(t.alice, third, "2026-03-02T03:00:00.000Z")).status).toBe(200);
    // Saving again keeps the first save time.
    expect((await t.save(t.alice, second, "2026-03-02T04:00:00.000Z")).status).toBe(200);

    const page1 = await t.savedPage(t.alice, { limit: "2" });
    expect(page1.items.map((item) => item.title)).toEqual(["Third", "First"]);
    expect(page1.items.every((item) => item.saved)).toBe(true);
    expect(page1.items[0]!.savedAt).toBe("2026-03-02T03:00:00.000Z");
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await t.savedPage(t.alice, { limit: "2", cursor: page1.nextCursor! });
    expect(page2.items.map((item) => item.title)).toEqual(["Second"]);
    expect(page2.items[0]!.savedAt).toBe("2026-03-02T01:00:00.000Z");
    expect(page2.nextCursor).toBeNull();

    // The feed and the post itself say whether the viewer saved it.
    const feed = await dispatch(t.runtime, {
      method: "GET",
      path: "/v1/learner/feed?sort=newest",
      headers: t.alice.headers,
    });
    const flags = Object.fromEntries(
      (feed.body as { items: SavedItem[] }).items.map((item) => [item.title, item.saved]),
    );
    expect(flags).toEqual({ First: true, Second: true, Third: true });
    const single = await dispatch(t.runtime, {
      method: "GET",
      path: `/v1/learner/spaces/${t.generalId}/posts/${first}`,
      headers: t.bob.headers,
    });
    expect((single.body as SavedItem).saved).toBe(false);

    const bad = await dispatch(t.runtime, {
      method: "GET",
      path: "/v1/learner/saved-posts?cursor=nope",
      headers: t.alice.headers,
    });
    expect(bad.status).toBe(400);
  }, 60_000);

  it("is private to each member and unsaving removes a post", async () => {
    const t = await setup();
    const first = await t.post(t.bob, "First", "2026-03-01T01:00:00.000Z");
    const before = (await t.runtime.db.select().from(schema.notifications)).length;
    await t.save(t.alice, first);
    // Saving notifies no one.
    expect(await t.runtime.db.select().from(schema.notifications)).toHaveLength(before);
    expect((await t.savedPage(t.bob)).items).toEqual([]);
    expect((await t.unsave(t.alice, first)).body).toEqual({ saved: false });
    expect((await t.savedPage(t.alice)).items).toEqual([]);
    // Unsaving twice is harmless.
    expect((await t.unsave(t.alice, first)).status).toBe(200);
  }, 60_000);

  it("refuses posts the member can't open, and hides saved ones they no longer can", async () => {
    const t = await setup();
    const general = await t.post(t.bob, "In general", "2026-03-01T01:00:00.000Z");
    const showcase = await t.post(t.bob, "In showcase", "2026-03-01T02:00:00.000Z", t.showcaseId);
    const gone = await t.post(t.bob, "Deleted later", "2026-03-01T03:00:00.000Z");
    for (const id of [general, showcase, gone]) expect((await t.save(t.alice, id)).status).toBe(200);
    expect((await t.save(t.alice, "pst_missing")).status).toBe(404);

    // Bob deletes his post, and the showcase space stops opening for members.
    const deleted = await dispatch(t.runtime, {
      method: "DELETE",
      path: `/v1/learner/community-posts/${gone}`,
      headers: t.bob.headers,
    });
    expect(deleted.status).toBe(200);
    await t.runtime.db
      .delete(schema.spaceUnlocks)
      .where(eq(schema.spaceUnlocks.spaceId, await t.spaceInternalId(t.showcaseId)));

    expect((await t.savedPage(t.alice)).items.map((item) => item.title)).toEqual([
      "In general",
    ]);
    expect((await t.save(t.alice, showcase)).status).toBe(404);
    expect((await t.save(t.alice, gone)).status).toBe(404);
    // They can still take it off their list.
    expect((await t.unsave(t.alice, showcase)).status).toBe(200);
    const rows = await t.runtime.db.select().from(schema.communitySavedPosts);
    expect(rows.map((row) => row.postId)).toHaveLength(2);
  }, 60_000);
});
