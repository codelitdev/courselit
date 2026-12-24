import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import {
  COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
  conversationPair,
  DIRECT_MESSAGE_RENOTIFY_AFTER_MS,
  type DirectMessageStanding,
  decodeDirectMessagesCursor,
  directMessageCannotSendReason,
  directMessageCannotStartReason,
  encodeDirectMessagesCursor,
  shouldNotifyDirectMessage,
} from "./community-direct-messages.js";
import * as schema from "./db/schema/index.js";
import { DIGEST_NOTIFICATION_TYPES } from "./notification-digest.js";
import {
  LEARNER_NOTIFICATION_TYPES,
  STAFF_NOTIFICATION_TYPES,
} from "./notifications.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const member: DirectMessageStanding = {
  member: true,
  team: false,
  banned: false,
  muted: false,
};
const team: DirectMessageStanding = {
  member: false,
  team: true,
  banned: false,
  muted: false,
};
const gone: DirectMessageStanding = {
  member: false,
  team: false,
  banned: false,
  muted: false,
};

function rules(
  overrides: Partial<Parameters<typeof directMessageCannotSendReason>[0]> = {},
) {
  return {
    enabled: true,
    policy: "everyone" as const,
    sender: member,
    recipient: member,
    blockedByMe: false,
    blockedByThem: false,
    ...overrides,
  };
}

describe("who may send a direct message", () => {
  it("lets members write to each other when messages are open to everyone", () => {
    expect(directMessageCannotSendReason(rules())).toBeNull();
  });

  it("refuses while messages are off, before anything else", () => {
    expect(
      directMessageCannotSendReason(
        rules({ enabled: false, sender: { ...member, banned: true } }),
      ),
    ).toBe("disabled");
  });

  it("refuses banned, suspended and muted senders, and people who left", () => {
    expect(
      directMessageCannotSendReason(rules({ sender: { ...member, banned: true } })),
    ).toBe("restricted");
    expect(
      directMessageCannotSendReason(rules({ sender: { ...member, muted: true } })),
    ).toBe("restricted");
    expect(directMessageCannotSendReason(rules({ sender: gone }))).toBe("not_member");
  });

  it("refuses recipients who left or are banned, but not muted ones", () => {
    expect(directMessageCannotSendReason(rules({ recipient: gone }))).toBe(
      "unavailable",
    );
    expect(
      directMessageCannotSendReason(rules({ recipient: { ...member, banned: true } })),
    ).toBe("unavailable");
    expect(
      directMessageCannotSendReason(rules({ recipient: { ...member, muted: true } })),
    ).toBeNull();
  });

  it("stops both sides of a block", () => {
    expect(directMessageCannotSendReason(rules({ blockedByMe: true }))).toBe(
      "blocked_by_you",
    );
    expect(directMessageCannotSendReason(rules({ blockedByThem: true }))).toBe(
      "blocked",
    );
  });

  it("keeps members to the team when the owner says so, both ways", () => {
    const teamOnly = { policy: "team" as const };
    expect(directMessageCannotSendReason(rules(teamOnly))).toBe("team_only");
    expect(
      directMessageCannotSendReason(rules({ ...teamOnly, recipient: team })),
    ).toBeNull();
    expect(
      directMessageCannotSendReason(rules({ ...teamOnly, sender: team })),
    ).toBeNull();
  });

  it("starts a conversation only with someone the sender can see, or the team", () => {
    expect(
      directMessageCannotStartReason({ ...rules(), recipientVisible: false }),
    ).toBe("not_visible");
    expect(
      directMessageCannotStartReason({ ...rules(), recipientVisible: true }),
    ).toBeNull();
    expect(
      directMessageCannotStartReason({
        ...rules({ recipient: team }),
        recipientVisible: false,
      }),
    ).toBeNull();
    expect(
      directMessageCannotStartReason({
        ...rules({ sender: team }),
        recipientVisible: false,
      }),
    ).toBeNull();
    // The send rules come first.
    expect(
      directMessageCannotStartReason({
        ...rules({ blockedByThem: true }),
        recipientVisible: false,
      }),
    ).toBe("blocked");
  });
});

describe("direct message notifications", () => {
  const at = (iso: string) => new Date(iso);
  it("notify once until the conversation is read, or after a quiet spell", () => {
    const now = at("2026-03-01T12:00:00.000Z");
    expect(shouldNotifyDirectMessage({ readAt: null, notifiedAt: null, now })).toBe(
      true,
    );
    const notifiedAt = at("2026-03-01T11:59:00.000Z");
    expect(shouldNotifyDirectMessage({ readAt: null, notifiedAt, now })).toBe(false);
    expect(
      shouldNotifyDirectMessage({
        readAt: at("2026-03-01T11:00:00.000Z"),
        notifiedAt,
        now,
      }),
    ).toBe(false);
    expect(
      shouldNotifyDirectMessage({
        readAt: at("2026-03-01T11:59:30.000Z"),
        notifiedAt,
        now,
      }),
    ).toBe(true);
    expect(
      shouldNotifyDirectMessage({
        readAt: null,
        notifiedAt,
        now: new Date(notifiedAt.getTime() + DIRECT_MESSAGE_RENOTIFY_AFTER_MS),
      }),
    ).toBe(true);
  });

  it("is a learner and staff notification type that can wait for the digest", () => {
    expect(LEARNER_NOTIFICATION_TYPES).toContain(
      COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
    );
    expect(STAFF_NOTIFICATION_TYPES).toContain(
      COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
    );
    expect(
      DIGEST_NOTIFICATION_TYPES.has(COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE),
    ).toBe(true);
  });
});

describe("direct message helpers", () => {
  it("orders a pair the same way whoever starts", () => {
    expect(conversationPair("b", "a")).toEqual(["a", "b"]);
    expect(conversationPair("a", "b")).toEqual(["a", "b"]);
  });

  it("round-trips cursors and refuses malformed ones", () => {
    const cursor = {
      at: new Date("2026-03-01T00:00:00.000Z"),
      id: "01890000-0000-7000-8000-000000000001",
    };
    expect(decodeDirectMessagesCursor(encodeDirectMessagesCursor(cursor))).toEqual(
      cursor,
    );
    expect(decodeDirectMessagesCursor("nope")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Through the API
// ---------------------------------------------------------------------------

type Headers = Record<string, string>;
type Person = { headers: Headers; publicId: string; accountId: string };
type Conversation = {
  id: string;
  member: { id: string; name: string; team: boolean; profileVisible: boolean };
  lastMessage: { preview: string; fromMe: boolean } | null;
  unreadCount: number;
  canSend: boolean;
  cannotSendReason: string | null;
  blockedByMe: boolean;
};
type Message = { id: string; fromMe: boolean; content: string; removed: boolean };

let runtime: Runtime;
let world: SeededWorld;
let admin: Headers;
let clock: Clock & { set(at: string): void };
let community: typeof schema.communities.$inferSelect;
const people: Record<string, Person> = {};

function settableClock(start: string): Clock & { set(at: string): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(next: string) {
      at = new Date(next);
    },
  };
}

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function request(method: string, path: string, headers: Headers, body?: unknown) {
  return dispatch(runtime, {
    method,
    path,
    headers,
    body: body as Record<string, unknown>,
  });
}

async function accountIdOf(publicId: string) {
  const [row] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, publicId));
  return row!.id;
}

async function signUp(key: string, name: string) {
  const school = world.schoolA.publicId;
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": school },
    body: {
      schoolId: school,
      email: `${key}@dm.test`,
      password: "learner-password-1",
      name,
    },
  });
  expect(response.status).toBe(201);
  const publicId = (response.body as { id: string }).id;
  people[key] = {
    headers: { cookie: cookieOf(response), "x-school-id": school },
    publicId,
    accountId: await accountIdOf(publicId),
  };
}

async function join(key: string, planId: string) {
  const response = await request(
    "POST",
    `/v1/learner/communities/${community.publicId}/checkout`,
    { ...people[key]!.headers, "idempotency-key": `join-${key}` },
    { planId, joiningReason: "Hello" },
  );
  expect(response.status).toBe(201);
  // Show in the directory, so other members can find them.
  const profile = await request(
    "PATCH",
    `/v1/learner/communities/${community.publicId}/profile`,
    people[key]!.headers,
    { showInDirectory: true },
  );
  expect(profile.status).toBe(200);
}

function setMessaging(body: Record<string, unknown>) {
  return request(
    "PATCH",
    `/v1/communities/${community.publicId}/messaging`,
    admin,
    body,
  );
}

async function start(from: string, to: string) {
  return request("POST", "/v1/learner/conversations", people[from]!.headers, {
    memberId: people[to]!.publicId,
  });
}

async function startOk(from: string, to: string): Promise<Conversation> {
  const response = await start(from, to);
  expect(response.status).toBe(200);
  return response.body as Conversation;
}

function send(from: string, conversationId: string, content: string) {
  return request(
    "POST",
    `/v1/learner/conversations/${conversationId}/messages`,
    people[from]!.headers,
    { content },
  );
}

async function messages(who: string, conversationId: string, query = "") {
  const response = await request(
    "GET",
    `/v1/learner/conversations/${conversationId}/messages${query}`,
    people[who]!.headers,
  );
  return response;
}

async function conversations(who: string) {
  const response = await request(
    "GET",
    "/v1/learner/conversations",
    people[who]!.headers,
  );
  expect(response.status).toBe(200);
  return response.body as {
    enabled: boolean;
    items: Conversation[];
    nextCursor: string | null;
  };
}

async function unread(who: string) {
  const response = await request(
    "GET",
    "/v1/learner/unread-messages",
    people[who]!.headers,
  );
  expect(response.status).toBe(200);
  return response.body as { enabled: boolean; unread: number };
}

async function membershipOf(key: string) {
  return and(
    eq(schema.learnerMemberships.schoolAccountId, people[key]!.accountId),
    eq(schema.learnerMemberships.entityType, "community"),
  )!;
}

async function dmNotifications(key: string) {
  return runtime.db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolAccountId, people[key]!.accountId),
        eq(schema.notifications.type, COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE),
      ),
    );
}

beforeAll(async () => {
  clock = settableClock("2026-03-01T00:00:00.000Z");
  runtime = await createPgliteRuntime({ clock });
  world = await seedWorld(runtime, clock);
  admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
  [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const plan = await request(
    "POST",
    `/v1/communities/${community.publicId}/plans`,
    admin,
    {
      name: "Free",
      kind: "free",
      type: "free",
    },
  );
  expect(plan.status).toBe(201);
  const planId = (plan.body as { id: string }).id;
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true, directoryEnabled: true })
    .where(eq(schema.communities.id, community.id));
  for (const [key, name] of [
    ["alice", "Alice Archer"],
    ["bob", "Bob Builder"],
    ["carol", "Carol Cook"],
    ["dave", "Dave Diver"],
    ["erin", "Erin Early"],
  ] as const) {
    await signUp(key, name);
    await join(key, planId);
  }
  await signUp("hidden", "Hidden Hana");
  await request(
    "POST",
    `/v1/learner/communities/${community.publicId}/checkout`,
    { ...people.hidden!.headers, "idempotency-key": "join-hidden" },
    { planId, joiningReason: "Hello" },
  );
  await signUp("outsider", "Oscar Outsider");
  // The owner, signed in to the school's site.
  const ownerSignIn = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-in",
    headers: { "x-school-id": world.schoolA.publicId },
    body: { schoolId: world.schoolA.publicId, email: world.owner.email },
  });
  expect(ownerSignIn.status).toBe(200);
  const ownerPublicId = (ownerSignIn.body as { id: string }).id;
  people.owner = {
    headers: { cookie: cookieOf(ownerSignIn), "x-school-id": world.schoolA.publicId },
    publicId: ownerPublicId,
    accountId: await accountIdOf(ownerPublicId),
  };
});

afterAll(async () => {
  await runtime?.close();
});

describe.serial("direct messages (#988)", () => {
  it("are off by default, and only staff change the settings", async () => {
    expect(await conversations("alice")).toEqual({
      enabled: false,
      items: [],
      nextCursor: null,
    });
    expect(await unread("alice")).toEqual({ enabled: false, unread: 0 });
    expect((await start("alice", "bob")).status).toBe(403);
    const settings = await request(
      "GET",
      `/v1/communities/${community.publicId}/messaging`,
      admin,
    );
    expect(settings.body).toEqual({
      communityId: community.publicId,
      enabled: false,
      whoCanMessage: "everyone",
    });
    expect(
      (
        await request(
          "PATCH",
          `/v1/communities/${community.publicId}/messaging`,
          people.alice!.headers,
          { enabled: true },
        )
      ).status,
    ).toBeGreaterThanOrEqual(401);
    expect((await setMessaging({ whoCanMessage: "nobody" })).status).toBe(400);
    const on = await setMessaging({ enabled: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, whoCanMessage: "everyone" });
  });

  it("lets members message each other privately and tracks what's unread", async () => {
    clock.set("2026-03-01T01:00:00.000Z");
    const opened = await startOk("alice", "bob");
    expect(opened.member).toMatchObject({
      id: people.bob!.publicId,
      name: "Bob Builder",
    });
    expect(opened).toMatchObject({ canSend: true, unreadCount: 0, lastMessage: null });
    // Opening again finds the same conversation, from either side.
    expect((await startOk("alice", "bob")).id).toBe(opened.id);
    expect((await startOk("bob", "alice")).id).toBe(opened.id);
    // An empty conversation isn't listed and tells nobody.
    expect((await conversations("bob")).items).toEqual([]);
    expect(await dmNotifications("bob")).toHaveLength(0);

    const first = await send("alice", opened.id, "Hi Bob");
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      fromMe: true,
      content: "Hi Bob",
      removed: false,
    });
    clock.set("2026-03-01T01:01:00.000Z");
    expect(
      (
        await send(
          "alice",
          opened.id,
          JSON.stringify({
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Are you around?" }],
              },
            ],
          }),
        )
      ).status,
    ).toBe(201);
    clock.set("2026-03-01T01:02:00.000Z");
    expect((await send("alice", opened.id, "   ")).status).toBe(400);
    const text = { type: "paragraph", content: [{ type: "text", text: "@x" }] };
    for (const node of [
      null,
      { type: "text", text: "@x", marks: 5 },
      { type: "image", attrs: { src: "https://elsewhere.example/a.png" } },
    ]) {
      const content = JSON.stringify({ type: "doc", content: [text, node] });
      expect((await send("alice", opened.id, content)).status).toBe(400);
    }

    const bobList = await conversations("bob");
    expect(bobList.enabled).toBe(true);
    expect(bobList.items).toHaveLength(1);
    expect(bobList.items[0]).toMatchObject({
      id: opened.id,
      member: { id: people.alice!.publicId, team: false, profileVisible: true },
      lastMessage: { preview: "Are you around?", fromMe: false },
      unreadCount: 2,
      canSend: true,
    });
    expect(await unread("bob")).toEqual({ enabled: true, unread: 1 });
    expect(await unread("alice")).toEqual({ enabled: true, unread: 0 });

    const page = await messages("bob", opened.id, "?limit=1");
    expect(page.status).toBe(200);
    const body = page.body as { items: Message[]; nextCursor: string | null };
    expect(body.items.map((item) => item.fromMe)).toEqual([false]);
    expect(body.nextCursor).not.toBeNull();
    const older = await messages(
      "bob",
      opened.id,
      `?limit=1&cursor=${encodeURIComponent(body.nextCursor!)}`,
    );
    expect((older.body as { items: Message[] }).items[0]!.content).toBe("Hi Bob");

    const read = await request(
      "POST",
      `/v1/learner/conversations/${opened.id}/read`,
      people.bob!.headers,
    );
    expect(read.body).toEqual({ unreadCount: 0 });
    expect(await unread("bob")).toEqual({ enabled: true, unread: 0 });

    // Nobody else can open it, not even the school's team.
    for (const who of ["carol", "owner", "outsider"]) {
      expect((await messages(who, opened.id)).status).toBe(404);
      expect((await send(who, opened.id, "Hello?")).status).toBe(404);
    }
  });

  it("notifies once for a burst, and again once the conversation was read", async () => {
    clock.set("2026-03-02T00:00:00.000Z");
    const conversation = await startOk("carol", "dave");
    for (let index = 0; index < 5; index += 1) {
      clock.set(`2026-03-02T00:0${index}:00.000Z`);
      expect((await send("carol", conversation.id, `Message ${index}`)).status).toBe(
        201,
      );
    }
    const first = await dmNotifications("dave");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      title: "New message",
      body: "Carol Cook sent you a message.",
      href: `/dashboard/messages/${conversation.id}`,
    });
    // Writing back doesn't notify the writer of their own messages.
    clock.set("2026-03-02T00:10:00.000Z");
    await request(
      "POST",
      `/v1/learner/conversations/${conversation.id}/read`,
      people.dave!.headers,
    );
    expect((await send("dave", conversation.id, "Hey")).status).toBe(201);
    expect(await dmNotifications("dave")).toHaveLength(1);
    expect(await dmNotifications("carol")).toHaveLength(1);
    // Dave read it, so Carol's next message tells him again.
    clock.set("2026-03-02T00:11:00.000Z");
    await send("carol", conversation.id, "One more thing");
    expect(await dmNotifications("dave")).toHaveLength(2);
    clock.set("2026-03-02T00:12:00.000Z");
    await send("carol", conversation.id, "And another");
    expect(await dmNotifications("dave")).toHaveLength(2);
  });

  it("holds the email for learners on the daily digest", async () => {
    clock.set("2026-03-03T00:00:00.000Z");
    await request("PATCH", "/v1/learner/notification-settings", people.erin!.headers, {
      emailDelivery: "daily",
    });
    const conversation = await startOk("alice", "erin");
    expect((await send("alice", conversation.id, "Digest me")).status).toBe(201);
    const items = await runtime.db
      .select()
      .from(schema.learnerNotificationDigestItems)
      .where(
        eq(
          schema.learnerNotificationDigestItems.schoolAccountId,
          people.erin!.accountId,
        ),
      );
    expect(items.map((item) => item.type)).toEqual([
      COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
    ]);
  });

  it("starts conversations only with members in the directory, or the team", async () => {
    // Hana didn't opt in to the directory.
    const hidden = await start("alice", "hidden");
    expect(hidden.status).toBe(403);
    expect(hidden.body).toMatchObject({ details: { reason: "not_visible" } });
    // The team reaches her, and she can write back.
    const fromOwner = await startOk("owner", "hidden");
    expect((await send("owner", fromOwner.id, "Welcome!")).status).toBe(201);
    expect((await send("hidden", fromOwner.id, "Thanks")).status).toBe(201);
    // Outsiders and missing people can't be reached.
    expect((await start("alice", "outsider")).status).toBe(403);
    expect(
      (
        await request("POST", "/v1/learner/conversations", people.alice!.headers, {
          memberId: "cnt_missing",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request("POST", "/v1/learner/conversations", people.alice!.headers, {
          memberId: people.alice!.publicId,
        })
      ).status,
    ).toBe(400);
    // The profile says whether the Message button applies.
    const profile = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${people.bob!.publicId}`,
      people.alice!.headers,
    );
    expect((profile.body as { canMessage: boolean }).canMessage).toBe(true);
    const own = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${people.alice!.publicId}`,
      people.alice!.headers,
    );
    expect((own.body as { canMessage: boolean }).canMessage).toBe(false);
  });

  it("keeps members to the team when the owner says so", async () => {
    expect((await setMessaging({ whoCanMessage: "team" })).status).toBe(200);
    const existing = (await conversations("alice")).items.find(
      (item) => item.member.id === people.bob!.publicId,
    )!;
    expect(existing).toMatchObject({ canSend: false, cannotSendReason: "team_only" });
    const refused = await send("alice", existing.id, "Still there?");
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ details: { reason: "team_only" } });
    expect((await start("carol", "erin")).status).toBe(403);
    // Members still reach the team, and the team reaches members.
    const toOwner = await startOk("alice", "owner");
    expect(toOwner.member.team).toBe(true);
    expect((await send("alice", toOwner.id, "Question for the team")).status).toBe(201);
    expect((await send("owner", toOwner.id, "Answer")).status).toBe(201);
    // Staff are told in the admin app, with a link to the site.
    const ownerNotes = await dmNotifications("owner");
    expect(ownerNotes.at(-1)).toMatchObject({ title: "New direct message" });
    expect(ownerNotes.at(-1)!.href).toContain(`/dashboard/messages/${toOwner.id}`);
    expect((await setMessaging({ whoCanMessage: "everyone" })).status).toBe(200);
  });

  it("blocks both ways until the blocker unblocks", async () => {
    const conversation = await startOk("alice", "bob");
    const blocked = await request(
      "PUT",
      `/v1/learner/blocked-members/${people.bob!.publicId}`,
      people.alice!.headers,
    );
    expect(blocked.body).toEqual({ blocked: true });
    expect(
      (
        await request(
          "PUT",
          `/v1/learner/blocked-members/${people.bob!.publicId}`,
          people.alice!.headers,
        )
      ).status,
    ).toBe(200);
    expect((await send("bob", conversation.id, "Hello?")).status).toBe(403);
    expect((await send("alice", conversation.id, "Hello?")).status).toBe(403);
    const asAlice = await request(
      "GET",
      `/v1/learner/conversations/${conversation.id}`,
      people.alice!.headers,
    );
    expect(asAlice.body).toMatchObject({
      blockedByMe: true,
      cannotSendReason: "blocked_by_you",
    });
    const asBob = await request(
      "GET",
      `/v1/learner/conversations/${conversation.id}`,
      people.bob!.headers,
    );
    expect(asBob.body).toMatchObject({
      blockedByMe: false,
      cannotSendReason: "blocked",
    });
    expect(
      (
        await request(
          "GET",
          `/v1/learner/communities/${community.publicId}/members/${people.alice!.publicId}`,
          people.bob!.headers,
        )
      ).body,
    ).toMatchObject({ canMessage: false });
    // Blocking yourself makes no sense.
    expect(
      (
        await request(
          "PUT",
          `/v1/learner/blocked-members/${people.alice!.publicId}`,
          people.alice!.headers,
        )
      ).status,
    ).toBe(400);
    const unblocked = await request(
      "DELETE",
      `/v1/learner/blocked-members/${people.bob!.publicId}`,
      people.alice!.headers,
    );
    expect(unblocked.body).toEqual({ blocked: false });
    expect((await send("bob", conversation.id, "Hello again")).status).toBe(201);
  });

  it("sends reported messages to the moderators, and only those messages", async () => {
    clock.set("2026-03-04T00:00:00.000Z");
    const conversation = await startOk("bob", "carol");
    await send("bob", conversation.id, "A private note");
    const rude = (await send("bob", conversation.id, "Something rude")).body as Message;
    expect(
      (
        await request(
          "POST",
          `/v1/learner/direct-messages/${rude.id}/report`,
          people.bob!.headers,
          { reason: "Self report" },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          "POST",
          `/v1/learner/direct-messages/${rude.id}/report`,
          people.dave!.headers,
          { reason: "Not mine" },
        )
      ).status,
    ).toBe(404);
    const reported = await request(
      "POST",
      `/v1/learner/direct-messages/${rude.id}/report`,
      people.carol!.headers,
      { reason: "Harassment" },
    );
    expect(reported.status).toBe(201);
    expect(
      (
        await request(
          "POST",
          `/v1/learner/direct-messages/${rude.id}/report`,
          people.carol!.headers,
          { reason: "Again" },
        )
      ).status,
    ).toBe(409);

    const reports = await request(
      "GET",
      `/v1/communities/${community.publicId}/reports?status=pending`,
      admin,
    );
    expect(reports.status).toBe(200);
    const items = (
      reports.body as {
        items: Array<{
          id: string;
          contentType: string;
          contentId: string;
          content: { content: string; author: { name: string } | null } | null;
        }>;
      }
    ).items.filter((item) => item.contentType === "message");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      contentId: rude.id,
      content: { content: "Something rude", author: { name: "Bob Builder" } },
    });
    expect(JSON.stringify(reports.body)).not.toContain("A private note");
    // Moderators are told.
    const staffAlert = await runtime.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.type, "community_content_reported"));
    expect(staffAlert.at(-1)?.body).toContain("direct message");

    // Accepting removes the message from the conversation; rejecting brings it back.
    const accepted = await request(
      "PATCH",
      `/v1/community-reports/${items[0]!.id}`,
      admin,
      {
        status: "accepted",
      },
    );
    expect(accepted.status).toBe(200);
    const after = (await messages("carol", conversation.id)).body as {
      items: Message[];
    };
    expect(after.items.find((item) => item.id === rude.id)).toMatchObject({
      removed: true,
      content: "",
    });
    const rejected = await request(
      "PATCH",
      `/v1/community-reports/${items[0]!.id}`,
      admin,
      {
        status: "rejected",
        rejectionReason: "Fine on reflection",
      },
    );
    expect(rejected.status).toBe(200);
    const restored = (await messages("carol", conversation.id)).body as {
      items: Message[];
    };
    expect(restored.items.find((item) => item.id === rude.id)).toMatchObject({
      removed: false,
      content: "Something rude",
    });
  });

  it("silences muted members, shuts banned ones out and stops people who left", async () => {
    const conversation = await startOk("dave", "erin");
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ mutedAt: clock.now() })
      .where(await membershipOf("dave"));
    expect((await send("dave", conversation.id, "Muted?")).status).toBe(403);
    expect((await messages("dave", conversation.id)).status).toBe(200);
    // Others can still write to a muted member.
    expect((await send("erin", conversation.id, "Hi muted Dave")).status).toBe(201);
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ mutedAt: null, status: "banned", statusBeforeBan: "active" })
      .where(await membershipOf("dave"));
    expect((await messages("dave", conversation.id)).status).toBe(403);
    expect(
      (await request("GET", "/v1/learner/conversations", people.dave!.headers)).status,
    ).toBe(403);
    expect(await unread("dave")).toEqual({ enabled: false, unread: 0 });
    const toBanned = await send("erin", conversation.id, "Still banned?");
    expect(toBanned.status).toBe(403);
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired", statusBeforeBan: null })
      .where(await membershipOf("dave"));
    // Someone who left can read but not write, and can't be written to.
    expect((await messages("dave", conversation.id)).status).toBe(200);
    expect((await send("dave", conversation.id, "Bye")).status).toBe(403);
    expect((await send("erin", conversation.id, "Come back")).status).toBe(403);
  });

  it("turns everything off when the owner turns messages off", async () => {
    expect((await setMessaging({ enabled: false })).status).toBe(200);
    expect((await conversations("alice")).enabled).toBe(false);
    const first = await runtime.db
      .select({ publicId: schema.communityConversations.publicId })
      .from(schema.communityConversations)
      .limit(1);
    expect((await messages("alice", first[0]!.publicId)).status).toBe(403);
    expect((await setMessaging({ enabled: true })).status).toBe(200);
  });
});
