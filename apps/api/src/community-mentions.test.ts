import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mentionTextNode } from "@courselit/api-contract/community-mentions";
import { and, eq } from "drizzle-orm";
import { MENTION_EMAILS_PER_RECIPIENT_HOUR } from "./community-mentions.js";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import {
  STAFF_NOTIFICATION_TYPES,
} from "./notifications.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

type Headers = Record<string, string>;
type Person = { headers: Headers; publicId: string; name: string };
type Suggestion = Record<string, unknown> & { id: string; name: string };
type Mention = { id: string; name: string; profileVisible: boolean };

let runtime: Runtime;
let world: SeededWorld;
let admin: Headers;
let community: typeof schema.communities.$inferSelect;
let loungeSpaceId: string;
let hangoutSpaceId: string;
const people: Record<string, Person> = {};

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function request(
  method: string,
  path: string,
  headers: Headers,
  body?: Record<string, unknown>,
) {
  const response = await dispatch(runtime, { method, path, headers, body });
  // Posts and comments notify from the worker's queue; run it as it would.
  await runQueuedNotificationFanouts(runtime.db, runtime.clock);
  return response;
}

async function signUp(key: string, name: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email: `${key}@mentions.test`,
      password: "learner-password-1",
      name,
    },
  });
  expect(response.status).toBe(201);
  people[key] = {
    headers: { cookie: cookieOf(response), "x-school-id": world.schoolA.publicId },
    publicId: (response.body as { id: string }).id,
    name,
  };
}

async function accountIdOf(key: string) {
  const [row] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, people[key]!.publicId));
  return row!.id;
}

/** A rich-text document: text, with `@key` for a mention of that person. */
function doc(...parts: string[]) {
  return JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: parts.map((part) =>
          part.startsWith("@")
            ? mentionTextNode({
                id: people[part.slice(1)]!.publicId,
                name: people[part.slice(1)]!.name,
              })
            : { type: "text", text: part },
        ),
      },
    ],
  });
}

async function suggest(key: string, search = "") {
  const response = await request(
    "GET",
    `/v1/learner/mention-suggestions${search ? `?search=${encodeURIComponent(search)}` : ""}`,
    people[key]!.headers,
  );
  return response;
}

async function suggestedNames(key: string, search = "") {
  const response = await suggest(key, search);
  expect(response.status).toBe(200);
  return (response.body as { items: Suggestion[] }).items.map((item) => item.name);
}

async function post(key: string, spaceId: string, content: string) {
  const response = await request(
    "POST",
    `/v1/learner/spaces/${spaceId}/posts`,
    people[key]!.headers,
    { title: `Post by ${key}`, content },
  );
  expect(response.status).toBe(201);
  return (response.body as { id: string }).id;
}

async function comment(key: string, postId: string, content: string) {
  const response = await request(
    "POST",
    `/v1/learner/community-posts/${postId}/comments`,
    people[key]!.headers,
    { content },
  );
  expect(response.status).toBe(201);
  return response.body as { id: string; mentions: Mention[] };
}

async function mentionNotifications(key: string) {
  return runtime.db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolAccountId, await accountIdOf(key)),
        eq(schema.notifications.type, "community_mention"),
      ),
    );
}

async function mentionCount(key: string) {
  return (await mentionNotifications(key)).length;
}

beforeAll(async () => {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  runtime = await createPgliteRuntime({ clock });
  world = await seedWorld(runtime, clock);
  admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
  [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const plan = async (name: string) => {
    const response = await request(
      "POST",
      `/v1/communities/${community.publicId}/plans`,
      admin,
      { name, kind: "free", type: "free" },
    );
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const basicPlanId = await plan("Basic");
  const insidersPlanId = await plan("Insiders");
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community.id));
  const lounge = await request("POST", "/v1/spaces", admin, {
    name: "Insiders lounge",
    unlocks: [{ entityType: "community", planIds: [insidersPlanId] }],
  });
  expect(lounge.status).toBe(201);
  loungeSpaceId = (lounge.body as { id: string }).id;
  const hangout = await request("POST", "/v1/spaces", admin, {
    name: "Hangout",
    unlocks: [{ entityType: "community" }],
  });
  expect(hangout.status).toBe(201);
  hangoutSpaceId = (hangout.body as { id: string }).id;

  for (const [key, name, planId] of [
    ["alice", "Alice Archer", insidersPlanId],
    ["bob", "Bob Builder", basicPlanId],
    ["carol", "Carol Cook", basicPlanId],
    ["dave", "Dave Diver", basicPlanId],
    ["erin", "Erin Quiet", basicPlanId],
    ["fay", "Fay Fern", basicPlanId],
  ] as const) {
    await signUp(key, name);
    const joined = await request(
      "POST",
      `/v1/learner/communities/${community.publicId}/checkout`,
      { ...people[key]!.headers, "idempotency-key": `join-${key}` },
      { planId, joiningReason: "Hello" },
    );
    expect(joined.status).toBe(201);
  }
  await signUp("oscar", "Oscar Outsider");
  const ownerSignIn = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-in",
    headers: { "x-school-id": world.schoolA.publicId },
    body: { schoolId: world.schoolA.publicId, email: world.owner.email },
  });
  expect(ownerSignIn.status).toBe(200);
  const [owner] = await runtime.db
    .select({ name: schema.schoolAccounts.displayName })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, (ownerSignIn.body as { id: string }).id));
  people.owner = {
    headers: { cookie: cookieOf(ownerSignIn), "x-school-id": world.schoolA.publicId },
    publicId: (ownerSignIn.body as { id: string }).id,
    name: owner!.name,
  };
});

afterAll(async () => {
  await runtime?.close();
});

describe("the @ picker", () => {
  it("suggests only people whose names the learner can already see, never emails", async () => {
    // Alice writes in the lounge (insiders only), Carol comments in the hangout.
    await post("alice", loungeSpaceId, doc("Insiders only"));
    const hangoutPost = await post("fay", hangoutSpaceId, doc("Hello all"));
    await comment("carol", hangoutPost, doc("Welcome"));

    const response = await suggest("bob");
    expect(response.status).toBe(200);
    const items = (response.body as { items: Suggestion[] }).items;
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(["id", "imageUrl", "name"]);
      expect(JSON.stringify(item)).not.toContain("@");
    }
    const names = items.map((item) => item.name);
    expect(names).toContain("Carol Cook");
    expect(names).toContain("Fay Fern");
    expect(names).toContain(people.owner!.name);
    // Alice only wrote where Bob can't read; Dave and Erin never wrote and
    // aren't in a directory; Oscar isn't a member; Bob is the one asking.
    for (const hidden of [
      "Alice Archer",
      "Dave Diver",
      "Erin Quiet",
      "Oscar Outsider",
      "Bob Builder",
    ]) {
      expect(names).not.toContain(hidden);
    }
    // Alice can read the hangout, so she may mention Fay and Carol.
    expect(await suggestedNames("alice")).toEqual(
      expect.arrayContaining(["Carol Cook", "Fay Fern"]),
    );
  });

  it("matches the start of a name or of a word in it", async () => {
    expect(await suggestedNames("bob", "car")).toEqual(["Carol Cook"]);
    expect(await suggestedNames("bob", "COOK")).toEqual(["Carol Cook"]);
    expect(await suggestedNames("bob", "ook")).toEqual([]);
    expect(await suggestedNames("bob", "%")).toEqual([]);
  });

  it("leaves out people who left the community, whatever they wrote in it", async () => {
    const setStatus = async (status: "active" | "expired") =>
      runtime.db
        .update(schema.learnerMemberships)
        .set({ status })
        .where(
          eq(schema.learnerMemberships.schoolAccountId, await accountIdOf("carol")),
        );
    await setStatus("expired");
    expect(await suggestedNames("bob", "car")).toEqual([]);
    await setStatus("active");
    expect(await suggestedNames("bob", "car")).toEqual(["Carol Cook"]);
  });

  it("adds members listed in the directory, only while it is on", async () => {
    expect(
      (
        await request(
          "PATCH",
          `/v1/learner/communities/${community.publicId}/profile`,
          people.dave!.headers,
          { showInDirectory: true },
        )
      ).status,
    ).toBe(200);
    expect(await suggestedNames("bob", "dave")).toEqual([]);
    const on = await request(
      "PATCH",
      `/v1/communities/${community.publicId}/directory`,
      admin,
      {
        enabled: true,
      },
    );
    expect(on.status).toBe(200);
    expect(await suggestedNames("bob", "dave")).toEqual(["Dave Diver"]);
    // Erin didn't opt in.
    expect(await suggestedNames("bob", "erin")).toEqual([]);
  });

  it("is closed to people outside the community", async () => {
    expect((await suggest("oscar")).status).toBe(403);
  });
});

describe("mention notifications", () => {
  it("tells people who can read the space, once, and never the author", async () => {
    const postId = await post(
      "bob",
      hangoutSpaceId,
      doc(
        "Hi ",
        "@carol",
        " ",
        "@alice",
        " ",
        "@oscar",
        " ",
        "@bob",
        " ",
        "@carol",
        " ",
        "@owner",
      ),
    );
    expect(await mentionCount("carol")).toBe(1);
    expect(await mentionCount("alice")).toBe(1);
    expect(await mentionCount("oscar")).toBe(0);
    expect(await mentionCount("bob")).toBe(0);
    const [carolNote] = await mentionNotifications("carol");
    expect(carolNote!.href).toBe(`/dashboard/s/${hangoutSpaceId}/${postId}`);
    // The team gets the staff notification, which links to the site.
    const ownerNotes = await mentionNotifications("owner");
    expect(ownerNotes).toHaveLength(1);
    expect(ownerNotes[0]!.title).toBe("You were mentioned");
    // Both say who it was.
    expect(carolNote!.body).toStartWith("Bob Builder mentioned you in “");
    expect(ownerNotes[0]!.body).toStartWith("Bob Builder mentioned you in “");

    // Bob can't read the lounge.
    await post("alice", loungeSpaceId, doc("Psst ", "@bob"));
    expect(await mentionCount("bob")).toBe(0);
  });

  it("tells only people newly mentioned when a post or comment is edited", async () => {
    const postId = await post("bob", hangoutSpaceId, doc("Ping ", "@fay"));
    expect(await mentionCount("fay")).toBe(1);
    const edit = (content: string) =>
      request("PATCH", `/v1/learner/community-posts/${postId}`, people.bob!.headers, {
        content,
      });
    expect((await edit(doc("Ping ", "@fay", " and ", "@erin"))).status).toBe(200);
    expect(await mentionCount("fay")).toBe(1);
    expect(await mentionCount("erin")).toBe(1);
    // Taking a mention out and putting it back doesn't notify again.
    expect((await edit(doc("Ping"))).status).toBe(200);
    expect((await edit(doc("Ping ", "@fay", " ", "@erin"))).status).toBe(200);
    expect(await mentionCount("fay")).toBe(1);
    expect(await mentionCount("erin")).toBe(1);

    const created = await comment("carol", postId, doc("Agreed ", "@dave"));
    const daveBefore = await mentionCount("dave");
    expect(daveBefore).toBe(1);
    const updated = await request(
      "PATCH",
      `/v1/learner/community-comments/${created.id}`,
      people.carol!.headers,
      { content: doc("Agreed ", "@dave", " ", "@fay") },
    );
    expect(updated.status).toBe(200);
    expect(await mentionCount("dave")).toBe(1);
    // A comment is its own place: Fay hears about this one too.
    expect(await mentionCount("fay")).toBe(2);
    const [comment_] = (await mentionNotifications("fay")).filter((note) =>
      note.href?.includes("#"),
    );
    expect(comment_!.href).toBe(
      `/dashboard/s/${hangoutSpaceId}/${postId}#${created.id}`,
    );
  });

  it("follows a post that is edited and moved in one go", async () => {
    const postId = await post("alice", hangoutSpaceId, doc("Moving"));
    const bobBefore = await mentionCount("bob");
    const moved = await request(
      "PATCH",
      `/v1/learner/community-posts/${postId}`,
      people.alice!.headers,
      { content: doc("Moving ", "@owner", " ", "@bob"), spaceId: loungeSpaceId },
    );
    expect(moved.status).toBe(200);
    expect((await mentionNotifications("owner")).map((note) => note.href)).toContainEqual(
      expect.stringContaining(`/dashboard/s/${loungeSpaceId}/${postId}`),
    );
    // Bob can't read the lounge, where the post is now.
    expect(await mentionCount("bob")).toBe(bobBefore);
  });

  it("respects the learner's preference for mentions", async () => {
    const off = await request(
      "PATCH",
      "/v1/learner/notification-preferences/community_mention",
      people.erin!.headers,
      { appEnabled: false, emailEnabled: false },
    );
    expect(off.status).toBe(200);
    const before = await mentionCount("erin");
    await post("bob", hangoutSpaceId, doc("Again ", "@erin"));
    expect(await mentionCount("erin")).toBe(before);
    const preferences = await request(
      "GET",
      "/v1/learner/notification-preferences",
      people.erin!.headers,
    );
    expect(
      (
        preferences.body as {
          items: Array<{ type: string; appEnabled: boolean; emailEnabled: boolean }>;
        }
      ).items,
    ).toContainEqual({
      type: "community_mention",
      appEnabled: false,
      emailEnabled: false,
    });
  });

  it("waits for the daily digest like other community activity", async () => {
    expect(STAFF_NOTIFICATION_TYPES).toContain("community_mention");
    const daily = await request(
      "PATCH",
      "/v1/learner/notification-settings",
      people.fay!.headers,
      { emailDelivery: "daily" },
    );
    expect(daily.status).toBe(200);
    await post("bob", hangoutSpaceId, doc("Digest ", "@fay"));
    const held = await runtime.db
      .select()
      .from(schema.learnerNotificationDigestItems)
      .where(
        and(
          eq(
            schema.learnerNotificationDigestItems.schoolAccountId,
            await accountIdOf("fay"),
          ),
          eq(schema.learnerNotificationDigestItems.type, "community_mention"),
        ),
      );
    expect(held).toHaveLength(1);
  });
});

describe("who hears about a comment", () => {
  it("leaves out people who can no longer open the space", async () => {
    const postId = await post("dave", hangoutSpaceId, "Thread");
    await comment("carol", postId, "Following along");
    const commentNotes = async (key: string) =>
      (
        await runtime.db
          .select()
          .from(schema.notifications)
          .where(eq(schema.notifications.schoolAccountId, await accountIdOf(key)))
      ).filter((row) => row.href?.includes(postId)).length;
    await comment("bob", postId, "First");
    expect(await commentNotes("carol")).toBe(1);
    const carolMembership = and(
      eq(schema.learnerMemberships.schoolAccountId, await accountIdOf("carol")),
      eq(schema.learnerMemberships.entityType, "community"),
    );
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(carolMembership);
    const before = await commentNotes("dave");
    await comment("bob", postId, "Second");
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "active" })
      .where(carolMembership);
    expect(await commentNotes("carol")).toBe(1);
    expect(await commentNotes("dave")).toBe(before + 1);
  });
});

describe("mention emails", () => {
  const mentionEmails = async (key: string) => {
    const notes = new Set(
      (await mentionNotifications(key)).map((row) => `notification:${row.publicId}`),
    );
    const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
    return jobs.filter((job) =>
      notes.has((job.payload as { idempotencyKey?: string }).idempotencyKey ?? ""),
    ).length;
  };

  it("stop after a few an hour from one member, and carry on in the app", async () => {
    const postId = await post("erin", hangoutSpaceId, "Busy thread");
    const total = MENTION_EMAILS_PER_RECIPIENT_HOUR + 2;
    for (const key of ["owner", "alice"]) {
      const [notes, emails] = [await mentionCount(key), await mentionEmails(key)];
      for (let index = 0; index < total; index += 1) {
        await comment("erin", postId, doc("Hey ", `@${key}`));
      }
      expect(await mentionCount(key)).toBe(notes + total);
      expect(await mentionEmails(key)).toBe(emails + MENTION_EMAILS_PER_RECIPIENT_HOUR);
    }
  });

  it("don't go to a deactivated account", async () => {
    const accountId = await accountIdOf("dave");
    const setStatus = (status: "active" | "deactivated") =>
      runtime.db
        .update(schema.schoolAccounts)
        .set({ status })
        .where(eq(schema.schoolAccounts.id, accountId));
    const queued = async () =>
      (await runtime.db.select().from(schema.integrationOutboxJobs)).filter(
        (job) => (job.payload as { to?: string }).to === "dave@mentions.test",
      ).length;
    const postId = await post("dave", hangoutSpaceId, "Before I go");
    const before = await queued();
    await setStatus("deactivated");
    await comment("fay", postId, "A comment on your post");
    await setStatus("active");
    expect(await queued()).toBe(before);
    await comment("fay", postId, "Another comment on your post");
    expect(await queued()).toBe(before + 1);
  });
});

describe("mentions in posts and comments", () => {
  it("come back with current names, linked only when the profile is visible", async () => {
    const postId = await post(
      "bob",
      hangoutSpaceId,
      doc("Thanks ", "@carol", " ", "@dave"),
    );
    await runtime.db
      .update(schema.schoolAccounts)
      .set({ displayName: "Carol Baker" })
      .where(eq(schema.schoolAccounts.publicId, people.carol!.publicId));
    const read = await request(
      "GET",
      `/v1/learner/spaces/${hangoutSpaceId}/posts/${postId}`,
      people.bob!.headers,
    );
    expect(read.status).toBe(200);
    expect((read.body as { mentions: Mention[] }).mentions).toEqual([
      { id: people.carol!.publicId, name: "Carol Baker", profileVisible: false },
      { id: people.dave!.publicId, name: "Dave Diver", profileVisible: true },
    ]);
    const feed = await request("GET", "/v1/learner/feed?limit=50", people.bob!.headers);
    expect(feed.status).toBe(200);
    const inFeed = (
      feed.body as { items: Array<{ id: string; mentions: Mention[] }> }
    ).items.find((item) => item.id === postId);
    expect(inFeed!.mentions.map((mention) => mention.name)).toEqual([
      "Carol Baker",
      "Dave Diver",
    ]);
    const created = await comment("dave", postId, doc("Hey ", "@carol"));
    expect(created.mentions).toEqual([
      { id: people.carol!.publicId, name: "Carol Baker", profileVisible: false },
    ]);
    const comments = await request(
      "GET",
      `/v1/learner/community-posts/${postId}/comments`,
      people.bob!.headers,
    );
    expect(
      (comments.body as { items: Array<{ mentions: Mention[] }> }).items[0]!.mentions,
    ).toHaveLength(1);
  });
});

describe("the shape of posts and comments", () => {
  const text = { type: "paragraph", content: [{ type: "text", text: "@hello" }] };
  const image = (src: string) => ({ type: "image", attrs: { src } });
  const content = (...nodes: unknown[]) => JSON.stringify({ type: "doc", content: nodes });
  const refused = { status: 400, body: { details: { reason: "invalid_content" } } };
  const malformed = [
    content(text, null),
    content({ type: "text", text: "@x", marks: {} }),
    content({ type: "paragraph", content: [{ text: "x" }] }),
  ];
  const elsewhere = "https://elsewhere.example/a.png";
  const write = (method: string, path: string, body: Record<string, unknown>) =>
    request(method, path, people.dave!.headers, body);

  it("refuses documents readers couldn't open, and images from elsewhere", async () => {
    const postId = await post("dave", hangoutSpaceId, content(text));
    const { id: commentId } = await comment("dave", postId, content(text));
    for (const bad of [...malformed, content(text, image(elsewhere))]) {
      for (const response of [
        await write("POST", `/v1/learner/spaces/${hangoutSpaceId}/posts`, { title: "T", content: bad }),
        await write("PATCH", `/v1/learner/community-posts/${postId}`, { content: bad }),
        await write("POST", `/v1/learner/community-posts/${postId}/comments`, { content: bad }),
        await write("PATCH", `/v1/learner/community-comments/${commentId}`, { content: bad }),
      ]) {
        expect(response).toMatchObject(refused);
      }
    }
    for (const bad of malformed) {
      expect(
        await request("POST", "/v1/community-post-drafts", admin, {
          spaceId: hangoutSpaceId,
          content: bad,
        }),
      ).toMatchObject(refused);
    }
  });

  it("accepts the school's own images, and keeps ones a post already had", async () => {
    const canonicalUrl = "https://cdn.example/school/a.png";
    await runtime.db.insert(schema.media).values({
      id: crypto.randomUUID(),
      publicId: "med_own_image",
      schoolId: world.schoolA.id,
      mediaLitId: "own-image",
      canonicalUrl,
      fileName: "a.png",
      mimeType: "image/png",
      byteSize: 10,
      kind: "image",
      accessPolicy: "public",
      purpose: "community",
      status: "active",
      createdAt: runtime.clock.now(),
      updatedAt: runtime.clock.now(),
    } as typeof schema.media.$inferInsert);
    const postId = await post("dave", hangoutSpaceId, content(text, image(canonicalUrl)));

    // Written before images were checked.
    await runtime.db
      .update(schema.communityPosts)
      .set({ content: content(text, image(elsewhere)) })
      .where(eq(schema.communityPosts.publicId, postId));
    const edited = content(text, text, image(elsewhere));
    const saved = await write("PATCH", `/v1/learner/community-posts/${postId}`, { content: edited });
    expect(saved.status).toBe(200);
  });

  it("still lists comments when a stored one is malformed", async () => {
    const postId = await post("dave", hangoutSpaceId, content(text));
    const { id } = await comment("dave", postId, content(text));
    for (const bad of malformed) {
      await runtime.db
        .update(schema.communityComments)
        .set({ content: bad })
        .where(eq(schema.communityComments.publicId, id));
      const list = await request(
        "GET",
        `/v1/learner/community-posts/${postId}/comments`,
        people.dave!.headers,
      );
      expect(list.status).toBe(200);
    }
  });
});
