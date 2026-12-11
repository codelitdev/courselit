import { beforeAll, describe, expect, it } from "bun:test";
import { mentionTextNode } from "@courselit/api-contract/community-mentions";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { updateLearnerNotificationSettings } from "./notification-digest.js";
import { NOTIFICATION_FANOUT_JOB } from "./notification-fanout.js";
import {
  runNotificationFanoutJob,
  runQueuedNotificationFanouts,
} from "./notification-fanout-jobs.js";
import {
  createAdminNotification,
  createLearnerNotification,
  createLearnerNotifications,
  updateLearnerNotificationPreference,
} from "./notifications.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { schoolSiteUrl } from "./membership-events.js";
import { queueSchoolEmails } from "./school-email-batch.js";
import { queueSchoolEmail, type SendSchoolEmailPayload } from "./school-emails.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import type { SignInMethod } from "./sign-in-policy.js";
import { accessibleSpaceIds, accessibleSpaceIdsForAccounts } from "./space-access.js";
import { dispatch } from "./test-learner-auth.js";

/**
 * Fan-outs (notification-fanout.ts) must tell exactly the people, and say
 * exactly what, the one-at-a-time code they replaced did. These tests run
 * that old code (kept here as `old…`) and the fan-out job on the same post
 * or comment and compare everything written: notifications, digest items
 * and emails.
 */

type Headers = Record<string, string>;
type Person = { headers: Headers; publicId: string; id: string; name: string };

let runtime: Runtime;
let world: SeededWorld;
let admin: Headers;
let community: typeof schema.communities.$inferSelect;
const spaces: Record<"general" | "vip" | "course", { publicId: string; id: string }> =
  {} as never;
let productPublicId: string;
const people: Record<string, Person> = {};
const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function request(method: string, path: string, headers: Headers, body?: unknown) {
  return dispatch(runtime, { method, path, headers, body });
}

async function signUp(key: string, name: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email: `${key}@fanout.test`,
      password: "learner-password-1",
      name,
    },
  });
  expect(response.status).toBe(201);
  const publicId = (response.body as { id: string }).id;
  const [row] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, publicId));
  people[key] = {
    headers: { cookie: cookieOf(response), "x-school-id": world.schoolA.publicId },
    publicId,
    id: row!.id,
    name,
  };
}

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

async function communityMembership(key: string) {
  const [row] = await runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolAccountId, people[key]!.id),
        eq(schema.learnerMemberships.entityType, "community"),
      ),
    );
  return row!;
}

/** Everything a fan-out writes, without ids, sorted. */
async function written(exclude: { notifications: string[]; digest: string[]; outbox: string[] }) {
  const notifications = await runtime.db
    .select()
    .from(schema.notifications)
    .where(
      exclude.notifications.length
        ? notInArray(schema.notifications.id, exclude.notifications)
        : undefined,
    );
  const digest = await runtime.db
    .select()
    .from(schema.learnerNotificationDigestItems)
    .where(
      exclude.digest.length
        ? notInArray(schema.learnerNotificationDigestItems.id, exclude.digest)
        : undefined,
    );
  const outbox = await runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.type, "send_system_email"),
        exclude.outbox.length
          ? notInArray(schema.integrationOutboxJobs.id, exclude.outbox)
          : undefined,
      ),
    );
  const sort = <T>(rows: T[]) =>
    rows.map((row) => JSON.stringify(row)).sort();
  return {
    ids: {
      notifications: notifications.map((row) => row.id),
      digest: digest.map((row) => row.id),
      outbox: outbox.map((row) => row.id),
    },
    // Staff "New space …" notices (linking to the site) come from unchanged
    // code that only the job runs; only what the fan-out replaced is compared.
    notifications: sort(
      notifications
        .filter((row) => !(row.title.startsWith("New space") && row.href?.startsWith("http")))
        .map((row) => ({
          account: row.schoolAccountId,
          type: row.type,
          title: row.title,
          body: row.body,
          href: row.href,
          readAt: row.readAt,
        })),
    ),
    digest: sort(
      digest.map((row) => ({
        account: row.schoolAccountId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
      })),
    ),
    emails: sort(
      outbox
        .map((row) => row.payload as Record<string, unknown>)
        .filter((payload) => payload.stream !== "staff")
        .map((payload) => ({
          ...payload,
          idempotencyKey: String(payload.idempotencyKey).replace(
            /^notification:.*/,
            "notification:*",
          ),
        })),
    ),
  };
}

type Snapshot = Awaited<ReturnType<typeof written>>;

async function clear(before: Snapshot, after: Snapshot) {
  const added = (key: keyof Snapshot["ids"]) =>
    after.ids[key].filter((id) => !before.ids[key].includes(id));
  if (added("notifications").length)
    await runtime.db
      .delete(schema.notifications)
      .where(inArray(schema.notifications.id, added("notifications")));
  if (added("digest").length)
    await runtime.db
      .delete(schema.learnerNotificationDigestItems)
      .where(inArray(schema.learnerNotificationDigestItems.id, added("digest")));
  if (added("outbox").length)
    await runtime.db
      .delete(schema.integrationOutboxJobs)
      .where(inArray(schema.integrationOutboxJobs.id, added("outbox")));
  // Each run counts its emails against the daily cap; start both at zero.
  await runtime.db.delete(schema.rateLimitEvents);
}

/** Runs `old` and then the fan-out job, and returns what each wrote. */
async function compare(old: () => Promise<void>) {
  const pending = await runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.type, NOTIFICATION_FANOUT_JOB),
        eq(schema.integrationOutboxJobs.status, "pending"),
      ),
    );
  expect(pending).toHaveLength(1);
  const empty = { notifications: [], digest: [], outbox: [] };
  const base = await written(empty);
  await runtime.db.delete(schema.rateLimitEvents);
  await old();
  const fromOld = await written(base.ids);
  await clear(base, fromOld);
  expect(await runQueuedNotificationFanouts(runtime.db, clock)).toBe(1);
  const fromJob = await written(base.ids);
  return { fromOld, fromJob };
}

/** The pre-fan-out `notifySpacePost`, learner part. */
async function oldNotifySpacePost(
  author: { schoolAccountId: string; authenticationMethod: SignInMethod },
  space: { id: string; publicId: string; name: string },
  postPublicId: string,
) {
  const schoolId = world.schoolA.id;
  const href = `/dashboard/s/${encodeURIComponent(space.publicId)}/${encodeURIComponent(postPublicId)}`;
  const followers = await runtime.db
    .select({ schoolAccountId: schema.spaceFollowers.schoolAccountId })
    .from(schema.spaceFollowers)
    .where(eq(schema.spaceFollowers.spaceId, space.id));
  const { t } = await schoolLearnerTranslator(runtime.db, schoolId);
  for (const { schoolAccountId } of followers) {
    if (schoolAccountId === author.schoolAccountId) continue;
    const accessible = await accessibleSpaceIds(
      runtime.db,
      schoolId,
      schoolAccountId,
      author.authenticationMethod,
    );
    if (!accessible.has(space.id)) continue;
    await createLearnerNotification(
      runtime.db,
      { schoolId, schoolAccountId },
      {
        type: "community_post_created",
        title: t("emails.learnerNotifications.newSpacePostTitle"),
        body: t("emails.learnerNotifications.newSpacePostBody", { space: space.name }),
        href,
      },
      clock,
    );
  }
}

/** The pre-fan-out `notifyCommunityMentions`, one candidate at a time. */
async function oldNotifyMentions(input: {
  authorAccountId: string;
  post: typeof schema.communityPosts.$inferSelect;
  comment?: typeof schema.communityComments.$inferSelect;
  mentioned: string[];
}) {
  const schoolId = world.schoolA.id;
  const [space] = await runtime.db
    .select()
    .from(schema.spaces)
    .where(eq(schema.spaces.id, input.post.spaceId!));
  const fragment = input.comment ? `#${encodeURIComponent(input.comment.publicId)}` : "";
  const learnerHref = `/dashboard/s/${encodeURIComponent(space!.publicId)}/${encodeURIComponent(input.post.publicId)}${fragment}`;
  const staff = new Set(
    (
      await runtime.db
        .select({ id: schema.memberships.schoolAccountId })
        .from(schema.memberships)
        .where(eq(schema.memberships.schoolId, schoolId))
    ).map((row) => row.id),
  );
  const { t } = await schoolLearnerTranslator(runtime.db, schoolId);
  for (const schoolAccountId of input.mentioned) {
    if (schoolAccountId === input.authorAccountId) continue;
    const access = await accessibleSpaceIds(runtime.db, schoolId, schoolAccountId, "email");
    if (!access.has(space!.id)) continue;
    if (staff.has(schoolAccountId)) {
      const siteUrl = await schoolSiteUrl(runtime.db, schoolId);
      await createAdminNotification(
        runtime.db,
        { schoolId, schoolAccountId },
        {
          type: "community_mention",
          title: "You were mentioned",
          body: input.comment
            ? `You were mentioned in a comment on “${input.post.title}”.`
            : `You were mentioned in “${input.post.title}”.`,
          href: siteUrl ? `${siteUrl}${learnerHref}` : null,
        },
        clock,
      );
    } else {
      await createLearnerNotification(
        runtime.db,
        { schoolId, schoolAccountId },
        {
          type: "community_mention",
          title: t("emails.learnerNotifications.mentionTitle"),
          body: input.comment
            ? t("emails.learnerNotifications.mentionCommentBody", { post: input.post.title })
            : t("emails.learnerNotifications.mentionPostBody", { post: input.post.title }),
          href: learnerHref,
        },
        clock,
      );
    }
  }
}

async function postRow(publicId: string) {
  const [row] = await runtime.db
    .select()
    .from(schema.communityPosts)
    .where(eq(schema.communityPosts.publicId, publicId));
  return row!;
}

beforeAll(async () => {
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
  const vipPlanId = await plan("VIP");
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community.id));
  const createSpace = async (name: string, unlocks: unknown[]) => {
    const response = await request("POST", "/v1/spaces", admin, { name, unlocks });
    expect(response.status).toBe(201);
    const publicId = (response.body as { id: string }).id;
    const [row] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, publicId));
    return { publicId, id: row!.id };
  };
  spaces.general = await createSpace("Lobby", [{ entityType: "community" }]);
  // Plan-locked: only VIP members get in.
  spaces.vip = await createSpace("VIP room", [{ entityType: "community", planIds: [vipPlanId] }]);
  const course = await request("POST", "/v1/products", admin, {
    kind: "course",
    title: "Pottery",
  });
  expect(course.status).toBe(201);
  productPublicId = (course.body as { id: string }).id;
  expect(
    (await request("PATCH", `/v1/products/${productPublicId}`, admin, { discussions: true }))
      .status,
  ).toBe(200);
  const courseRead = await request("GET", `/v1/products/${productPublicId}`, admin);
  const coursePublicId = (courseRead.body as { discussionSpaceId: string }).discussionSpaceId;
  const [courseSpace] = await runtime.db
    .select({ id: schema.spaces.id })
    .from(schema.spaces)
    .where(eq(schema.spaces.publicId, coursePublicId));
  spaces.course = { publicId: coursePublicId, id: courseSpace!.id };

  const members = [
    ["author", "Ann Author", basicPlanId],
    ["active", "Abe Active", basicPlanId],
    ["vip", "Val Vip", vipPlanId],
    ["pending", "Pat Pending", basicPlanId],
    ["banned", "Ben Banned", basicPlanId],
    ["muted", "Mia Muted", basicPlanId],
    ["appOff", "Otto Appoff", basicPlanId],
    ["emailOff", "Eve Emailoff", basicPlanId],
    ["daily", "Dan Daily", basicPlanId],
    ["deleting", "Del Deleting", basicPlanId],
  ] as const;
  for (const [key, name, planId] of members) {
    await signUp(key, name);
    const joined = await request(
      "POST",
      `/v1/learner/communities/${community.publicId}/checkout`,
      { ...people[key]!.headers, "idempotency-key": `join-${key}` },
      { planId, joiningReason: "Hello" },
    );
    expect(joined.status).toBe(201);
  }
  await signUp("productOnly", "Paula Product");
  await signUp("outsider", "Oscar Outsider");
  const now = clock.now();
  const setMembership = async (key: string, values: Record<string, unknown>) => {
    await runtime.db
      .update(schema.learnerMemberships)
      .set(values)
      .where(eq(schema.learnerMemberships.id, (await communityMembership(key)).id));
  };
  await setMembership("pending", { status: "pending" });
  await setMembership("banned", { status: "banned", statusBeforeBan: "active" });
  await setMembership("muted", { mutedAt: now });
  // A course purchase opens the course's discussion, even when banned.
  for (const key of ["banned", "productOnly", "active"]) {
    await runtime.db.insert(schema.learnerMemberships).values({
      id: uuidv7(clock),
      publicId: `lrm_course_${key}`,
      schoolId: world.schoolA.id,
      schoolAccountId: people[key]!.id,
      entityType: "product",
      entityId: productPublicId,
      paymentPlanId: null,
      status: "active",
      role: null,
      isIncludedInPlan: false,
      parentMembershipId: null,
      joiningReason: "",
      createdAt: now,
      updatedAt: now,
    });
  }
  const target = (key: string) => ({ schoolId: world.schoolA.id, schoolAccountId: people[key]!.id });
  for (const type of ["community_post_created", "community_comment", "community_mention"]) {
    await updateLearnerNotificationPreference(runtime.db, target("appOff"), type, false, true, clock);
    await updateLearnerNotificationPreference(runtime.db, target("emailOff"), type, true, false, clock);
  }
  await updateLearnerNotificationSettings(runtime.db, target("daily"), "daily", clock);
  await runtime.db
    .update(schema.schoolAccounts)
    .set({ status: "deletion_pending" })
    .where(eq(schema.schoolAccounts.id, people.deleting!.id));

  // Everyone, and the team's owner, follows every space.
  const [ownerAccount] = await runtime.db
    .select({
      id: schema.schoolAccounts.id,
      publicId: schema.schoolAccounts.publicId,
      name: schema.schoolAccounts.displayName,
    })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(
      and(eq(schema.memberships.schoolId, world.schoolA.id), eq(schema.memberships.isOwner, true)),
    );
  people.owner = { headers: admin, ...ownerAccount! };
  for (const space of Object.values(spaces)) {
    for (const person of Object.values(people)) {
      await runtime.db
        .insert(schema.spaceFollowers)
        .values({
          id: uuidv7(clock),
          schoolId: world.schoolA.id,
          spaceId: space.id,
          schoolAccountId: person.id,
          createdAt: now,
        })
        .onConflictDoNothing();
    }
  }
  // Setting up queued fan-outs of its own (none expected); start clean.
  await runQueuedNotificationFanouts(runtime.db, clock);
});

describe("accessibleSpaceIdsForAccounts", () => {
  it("agrees with accessibleSpaceIds for every account and sign-in method", async () => {
    const ids = [
      ...Object.values(people).map((person) => person.id),
      // The seeded team member, with whatever permissions the seed gave.
      ...(
        await runtime.db
          .select({ id: schema.memberships.schoolAccountId })
          .from(schema.memberships)
          .where(eq(schema.memberships.schoolId, world.schoolA.id))
      ).map((row) => row.id),
    ];
    for (const method of ["email", "google", "sso"] as const) {
      const bulk = await accessibleSpaceIdsForAccounts(runtime.db, world.schoolA.id, ids, method);
      for (const id of ids) {
        const single = await accessibleSpaceIds(runtime.db, world.schoolA.id, id, method);
        expect([...bulk.get(id)!].sort()).toEqual([...single].sort());
      }
    }
    const access = await accessibleSpaceIdsForAccounts(
      runtime.db,
      world.schoolA.id,
      Object.values(people).map((person) => person.id),
      "email",
    );
    const reaches = (key: string, space: keyof typeof spaces) =>
      access.get(people[key]!.id)!.has(spaces[space].id);
    expect(reaches("active", "general")).toBe(true);
    expect(reaches("active", "vip")).toBe(false);
    expect(reaches("vip", "vip")).toBe(true);
    expect(reaches("pending", "general")).toBe(false);
    expect(reaches("banned", "general")).toBe(false);
    expect(reaches("banned", "course")).toBe(true);
    expect(reaches("muted", "general")).toBe(true);
    expect(reaches("productOnly", "general")).toBe(false);
    expect(reaches("productOnly", "course")).toBe(true);
    expect(reaches("outsider", "general")).toBe(false);
    expect(reaches("owner", "vip")).toBe(true);
    // A team member signed in through SSO carries no team powers.
    const sso = await accessibleSpaceIdsForAccounts(
      runtime.db,
      world.schoolA.id,
      [people.owner!.id],
      "sso",
    );
    expect(sso.get(people.owner!.id)!.has(spaces.vip.id)).toBe(false);
    expect((await accessibleSpaceIdsForAccounts(runtime.db, world.schoolA.id, [], "email")).size).toBe(0);
  });
});

describe("space post fan-out", () => {
  for (const space of ["general", "vip", "course"] as const) {
    it(`notifies the same followers, the same way, as before (${space})`, async () => {
      const response = await request(
        "POST",
        `/v1/learner/spaces/${spaces[space].publicId}/posts`,
        people[space === "course" ? "active" : space === "vip" ? "vip" : "author"]!.headers,
        { title: `Hello ${space}`, content: doc("Hi all") },
      );
      expect(response.status).toBe(201);
      const post = await postRow((response.body as { id: string }).id);
      // The request only queued the job.
      expect(
        await runtime.db
          .select()
          .from(schema.notifications)
          .where(eq(schema.notifications.href, `/dashboard/s/${spaces[space].publicId}/${post.publicId}`)),
      ).toEqual([]);
      const [spaceRow] = await runtime.db
        .select()
        .from(schema.spaces)
        .where(eq(schema.spaces.id, spaces[space].id));
      const { fromOld, fromJob } = await compare(() =>
        oldNotifySpacePost(
          { schoolAccountId: post.schoolAccountId!, authenticationMethod: "email" },
          spaceRow!,
          post.publicId,
        ),
      );
      expect(fromJob.notifications).toEqual(fromOld.notifications);
      expect(fromJob.digest).toEqual(fromOld.digest);
      expect(fromJob.emails).toEqual(fromOld.emails);

      const notified = new Set(
        fromJob.notifications.map((row) => (JSON.parse(row) as { account: string }).account),
      );
      const keysNotified = Object.entries(people)
        .filter(([, person]) => notified.has(person.id))
        .map(([key]) => key)
        .sort();
      const expected = {
        // Muted members still read and hear; app-off, author, pending,
        // banned and plan-locked ones don't get an in-app notification.
        general: ["active", "daily", "deleting", "emailOff", "muted", "owner", "vip"],
        vip: ["owner"],
        course: ["banned", "owner", "productOnly"],
      }[space];
      expect(keysNotified).toEqual(expected);
      const emailed = fromJob.emails.map((row) => (JSON.parse(row) as { to: string }).to);
      expect(emailed).not.toContain("emailoff@fanout.test");
      expect(emailed).not.toContain("daily@fanout.test");
      expect(emailed).not.toContain("deleting@fanout.test");
      if (space === "general") {
        expect(emailed).toContain("appoff@fanout.test");
        expect(fromJob.digest).toHaveLength(1);
      }
    });
  }
});

describe("comment fan-out", () => {
  it("notifies the author, subscribers and the mentioned as before, each mention too", async () => {
    const created = await request(
      "POST",
      `/v1/learner/spaces/${spaces.general.publicId}/posts`,
      people.author!.headers,
      { title: "Thread", content: doc("Talk here") },
    );
    expect(created.status).toBe(201);
    const post = await postRow((created.body as { id: string }).id);
    await runQueuedNotificationFanouts(runtime.db, clock);
    // Subscribers: everyone who comments.
    // Muted members read but can't comment.
    for (const key of ["active", "appOff", "daily"]) {
      const response = await request(
        "POST",
        `/v1/learner/community-posts/${post.publicId}/comments`,
        people[key]!.headers,
        { content: doc(`From ${key}`) },
      );
      expect(response.status).toBe(201);
    }
    await runQueuedNotificationFanouts(runtime.db, clock);

    // Emma, a subscriber, mentions Abe (subscriber), the owner (staff), Val
    // (not subscribed) and herself.
    const response = await request(
      "POST",
      `/v1/learner/community-posts/${post.publicId}/comments`,
      people.emailOff!.headers,
      { content: doc("Thanks ", "@active", " ", "@owner", " ", "@vip", " ", "@emailOff") },
    );
    expect(response.status).toBe(201);
    const [comment] = await runtime.db
      .select()
      .from(schema.communityComments)
      .where(eq(schema.communityComments.publicId, (response.body as { id: string }).id));
    const { fromOld, fromJob } = await compare(async () => {
      const subscribers = await runtime.db
        .select({ id: schema.communityPostSubscribers.schoolAccountId })
        .from(schema.communityPostSubscribers)
        .where(eq(schema.communityPostSubscribers.postId, post.id));
      const recipients = new Set<string>([post.schoolAccountId!]);
      for (const row of subscribers) recipients.add(row.id);
      recipients.delete(comment!.schoolAccountId!);
      const { t } = await schoolLearnerTranslator(runtime.db, world.schoolA.id);
      for (const schoolAccountId of recipients) {
        await createLearnerNotification(
          runtime.db,
          { schoolId: world.schoolA.id, schoolAccountId },
          {
            type: "community_comment",
            title: t("emails.learnerNotifications.newCommentTitle"),
            body: t("emails.learnerNotifications.newCommentBody", { post: post.title }),
            href: `/dashboard/s/${spaces.general.publicId}/${post.publicId}#${comment!.publicId}`,
          },
          clock,
        );
      }
      await oldNotifyMentions({
        authorAccountId: comment!.schoolAccountId!,
        post,
        comment: comment!,
        mentioned: ["active", "owner", "vip", "emailOff"].map((key) => people[key]!.id),
      });
      // The mention records are once per person; let the job record them again.
      await runtime.db
        .delete(schema.communityMentions)
        .where(eq(schema.communityMentions.contentId, comment!.id));
    });
    expect(fromJob.notifications).toEqual(fromOld.notifications);
    expect(fromJob.digest).toEqual(fromOld.digest);
    expect(fromJob.emails).toEqual(fromOld.emails);

    const kinds = (key: string) =>
      fromJob.notifications
        .map((row) => JSON.parse(row) as { account: string; type: string })
        .filter((row) => row.account === people[key]!.id)
        .map((row) => row.type)
        .sort();
    // A mentioned subscriber hears about both, as before.
    expect(kinds("active")).toEqual(["community_comment", "community_mention"]);
    expect(kinds("vip")).toEqual(["community_mention"]);
    expect(kinds("owner")).toEqual(["community_mention"]);
    expect(kinds("author")).toEqual(["community_comment"]);
    expect(kinds("emailOff")).toEqual([]);
    expect(kinds("appOff")).toEqual([]);
    expect(kinds("pending")).toEqual([]);
  });
});

describe("fan-out jobs", () => {
  it("never notify anyone twice when a job runs again", async () => {
    const response = await request(
      "POST",
      `/v1/learner/spaces/${spaces.general.publicId}/posts`,
      people.author!.headers,
      { title: "Once only", content: doc("Hi") },
    );
    expect(response.status).toBe(201);
    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.type, NOTIFICATION_FANOUT_JOB),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      );
    const count = async () =>
      (await runtime.db.select().from(schema.notifications)).length;
    const before = await count();
    expect(await runNotificationFanoutJob(runtime.db, job!.schoolId, job!.payload, clock)).toBe(
      "fanned_out",
    );
    const after = await count();
    expect(after).toBeGreaterThan(before);
    // A retry (the worker died before marking the job done) finds the mark.
    expect(await runNotificationFanoutJob(runtime.db, job!.schoolId, job!.payload, clock)).toBe(
      "already_done",
    );
    expect(await count()).toBe(after);
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ status: "done" })
      .where(eq(schema.integrationOutboxJobs.id, job!.id));
  });

  it("write nothing when a fan-out fails, so the retry sends everything once", async () => {
    const response = await request(
      "POST",
      `/v1/learner/spaces/${spaces.general.publicId}/posts`,
      people.author!.headers,
      { title: "Flaky", content: doc("Hi") },
    );
    expect(response.status).toBe(201);
    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.type, NOTIFICATION_FANOUT_JOB),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      );
    const count = async () =>
      (await runtime.db.select().from(schema.notifications)).length;
    const before = await count();
    // Fail late: staff and follower notifications are already written in the
    // job's transaction when the daily-digest learner's item is refused.
    await runtime.db.execute(sql`
      CREATE FUNCTION fanout_test_boom() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`);
    await runtime.db.execute(sql`
      CREATE TRIGGER fanout_test_boom BEFORE INSERT ON learner_notification_digest_items
      FOR EACH ROW EXECUTE FUNCTION fanout_test_boom()`);
    try {
      await expect(
        runNotificationFanoutJob(runtime.db, job!.schoolId, job!.payload, clock),
      ).rejects.toThrow();
    } finally {
      await runtime.db.execute(
        sql`DROP TRIGGER fanout_test_boom ON learner_notification_digest_items`,
      );
      await runtime.db.execute(sql`DROP FUNCTION fanout_test_boom()`);
    }
    expect(await count()).toBe(before);
    expect(await runNotificationFanoutJob(runtime.db, job!.schoolId, job!.payload, clock)).toBe(
      "fanned_out",
    );
    const after = await count();
    expect(after).toBeGreaterThan(before);
    expect(await runNotificationFanoutJob(runtime.db, job!.schoolId, job!.payload, clock)).toBe(
      "already_done",
    );
    expect(await count()).toBe(after);
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ status: "done" })
      .where(eq(schema.integrationOutboxJobs.id, job!.id));
  });
});

describe("createLearnerNotifications", () => {
  it("gives each learner what createLearnerNotification gives them", async () => {
    const keys = ["active", "appOff", "emailOff", "daily", "deleting", "muted"];
    const input = {
      type: "community_comment",
      title: "New comment",
      body: "Someone commented.",
      href: "/dashboard",
    };
    const empty = { notifications: [], digest: [], outbox: [] };
    const base = await written(empty);
    await runtime.db.delete(schema.rateLimitEvents);
    for (const key of keys) {
      await createLearnerNotification(
        runtime.db,
        { schoolId: world.schoolA.id, schoolAccountId: people[key]!.id },
        input,
        clock,
      );
    }
    const one = await written(base.ids);
    await clear(base, one);
    const created = await createLearnerNotifications(
      runtime.db,
      world.schoolA.id,
      keys.map((key) => ({ schoolAccountId: people[key]!.id, ...input })),
      clock,
    );
    created.deliver();
    const many = await written(base.ids);
    expect(many.notifications).toEqual(one.notifications);
    expect(many.digest).toEqual(one.digest);
    expect(many.emails).toEqual(one.emails);
    expect(created.notifications.map((item) => item.schoolAccountId).sort()).toEqual(
      ["active", "emailOff", "daily", "deleting", "muted"].map((key) => people[key]!.id).sort(),
    );
    await clear(base, many);
  });
});

describe("queueSchoolEmails", () => {
  async function outbox(since: string[]) {
    const rows = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.type, "send_system_email"),
          since.length ? notInArray(schema.integrationOutboxJobs.id, since) : undefined,
        ),
      );
    // The owners' "emails held back" notice is staff mail, not under test.
    return rows.filter((row) => (row.payload as { stream?: string }).stream !== "staff");
  }
  const payloads = (n: number, extra: Partial<SendSchoolEmailPayload> = {}) =>
    Array.from({ length: n }, (_, i) => ({
      to: `person${i}@fanout.test`,
      subject: `Hello\nthere ${i}`,
      html: `<p>Hi ${i}</p>`,
      text: `Hi ${i}`,
      idempotencyKey: `batch-test:${i}`,
      ...extra,
    }));

  for (const [label, stream, used, extra] of [
    ["notifications within the cap", "notifications", 0, {}],
    ["notifications across the cap", "notifications", 497, {}],
    ["transactional across the cap", "transactional", 197, {}],
    [
      "time-bound transactional across the cap",
      "transactional",
      197,
      { expiresAt: "2026-03-10T12:00:00.000Z" },
    ],
    ["already expired mail", "transactional", 0, { expiresAt: "2026-03-09T00:00:00.000Z" }],
  ] as const) {
    it(`queues what queueSchoolEmail would: ${label}`, async () => {
      const billingMode = process.env.BILLING_MODE;
      delete process.env.BILLING_MODE;
      try {
        // No paid plan: the trial's caps (500 notifications, 200 transactional).
        await runtime.db
          .update(schema.schools)
          .set({ lastPlan: null })
          .where(eq(schema.schools.id, world.schoolA.id));
        const prefill = async () => {
          await runtime.db.delete(schema.rateLimitEvents);
          if (used > 0) {
            await runtime.db.insert(schema.rateLimitEvents).values(
              Array.from({ length: used }, () => ({
                id: uuidv7(clock),
                schoolId: world.schoolA.id,
                userId: "system",
                scope: "platform_mail",
                action: stream,
                subjectId: world.schoolA.id,
                fingerprint: null,
                createdAt: clock.now(),
              })),
            );
          }
        };
        const list = payloads(6, extra);
        const existing = (await outbox([])).map((row) => row.id);
        await prefill();
        const single: string[] = [];
        for (const payload of list) {
          single.push(await queueSchoolEmail(runtime.db, world.schoolA.id, payload, clock, stream));
        }
        const fromSingle = await outbox(existing);
        const rateSingle = (await runtime.db.select().from(schema.rateLimitEvents)).map(
          (row) => `${row.scope}:${row.action}`,
        );
        if (fromSingle.length)
          await runtime.db.delete(schema.integrationOutboxJobs).where(
            inArray(
              schema.integrationOutboxJobs.id,
              fromSingle.map((row) => row.id),
            ),
          );
        await prefill();
        const batch = await queueSchoolEmails(runtime.db, world.schoolA.id, list, clock, stream);
        const fromBatch = await outbox(existing);
        const rateBatch = (await runtime.db.select().from(schema.rateLimitEvents)).map(
          (row) => `${row.scope}:${row.action}`,
        );
        expect(batch as string[]).toEqual(single);
        const shape = (rows: typeof fromSingle) =>
          rows
            .map((row) =>
              JSON.stringify({
                payload: row.payload,
                nextAttemptAt: row.nextAttemptAt,
                status: row.status,
              }),
            )
            .sort();
        expect(shape(fromBatch)).toEqual(shape(fromSingle));
        expect(rateBatch.sort()).toEqual(rateSingle.sort());
        if (fromBatch.length)
          await runtime.db.delete(schema.integrationOutboxJobs).where(
            inArray(
              schema.integrationOutboxJobs.id,
              fromBatch.map((row) => row.id),
            ),
          );
      } finally {
        if (billingMode === undefined) delete process.env.BILLING_MODE;
        else process.env.BILLING_MODE = billingMode;
        await runtime.db.delete(schema.rateLimitEvents);
      }
    });
  }
});
