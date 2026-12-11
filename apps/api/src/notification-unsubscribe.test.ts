import { describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import {
  processNotificationDigests,
  updateLearnerNotificationSettings,
} from "./notification-digest.js";
import { LEARNER_NOTIFICATION_TYPES } from "./notification-email-policy.js";
import { signUnsubscribeToken } from "./notification-unsubscribe.js";
import { createLearnerNotification } from "./notifications.js";
import { createPgliteRuntime } from "./runtime.js";
import {
  PLATFORM_MAIL_DAILY_CAPS,
  type SendSchoolEmailPayload,
} from "./school-emails.js";
import { seedWorld } from "./seed.js";
import { signUpLearner } from "./test-learner-auth.js";

const DAY = 24 * 60 * 60 * 1000;

async function setUp(billingMode: "oss" | "cloud" = "oss") {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  let at = new Date("2026-05-01T09:30:00.000Z").getTime();
  const clock: Clock & { advance(ms: number): void } = {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
  const runtime = await createPgliteRuntime({ clock, billingMode });
  const world = await seedWorld(runtime, clock);
  const learner = async (email: string) => {
    const signedUp = await signUpLearner(
      runtime.db,
      { email, name: email.split("@")[0]!, schoolPublicId: world.schoolA.publicId },
      clock,
      `req-${email}`,
    );
    if (!signedUp.ok) throw new Error("sign up failed");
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
      cookie: `courselit.learner.session=${signedUp.token}`,
      target: { schoolId: world.schoolA.id, schoolAccountId: account!.id },
      email,
    };
  };
  const emailsTo = async (email: string) =>
    (
      await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.type, "send_system_email"))
    )
      .map((job) => job.payload as SendSchoolEmailPayload)
      .filter((payload) => payload.to === email);
  const preferences = async (cookie: string) => {
    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/notification-preferences",
      headers: { cookie },
    });
    expect(listed.status).toBe(200);
    return new Map(
      (
        listed.body as {
          items: { type: string; appEnabled: boolean; emailEnabled: boolean }[];
        }
      ).items.map((item) => [item.type, item]),
    );
  };
  const post = (
    schoolPublicId: string,
    action: string,
    token: string,
    body?: unknown,
  ) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/public/${schoolPublicId}/notification-emails/${action}/${encodeURIComponent(token)}`,
      headers:
        body === undefined
          ? { "content-type": "application/x-www-form-urlencoded" }
          : { "content-type": "application/json" },
      body,
    });
  return { runtime, world, clock, learner, emailsTo, preferences, post };
}

/** The token in an email's List-Unsubscribe header. */
function tokenOf(payload: SendSchoolEmailPayload | undefined): string {
  const header = payload?.headers?.["List-Unsubscribe"] ?? "";
  const match = /\/unsubscribe\/([^>]+)>$/.exec(header);
  if (!match) throw new Error(`no unsubscribe link in ${header}`);
  return decodeURIComponent(match[1]!);
}

describe("learner notification email preferences", () => {
  it("lists the defaults: mentions and replies on, new posts and likes off", async () => {
    const { runtime, learner, preferences } = await setUp();
    const ana = await learner("ana@example.com");
    const listed = await preferences(ana.cookie);
    expect(listed.get("community_post_created")).toEqual({
      type: "community_post_created",
      appEnabled: true,
      emailEnabled: false,
    });
    expect(listed.get("community_post_liked")?.emailEnabled).toBe(false);
    expect(listed.get("community_mention")?.emailEnabled).toBe(true);
    expect(listed.get("community_reply")?.emailEnabled).toBe(true);
    expect(listed.get("community_comment")?.emailEnabled).toBe(true);
    expect(listed.get("community_thread_activity")).toEqual({
      type: "community_thread_activity",
      appEnabled: true,
      emailEnabled: false,
    });
    expect(listed.get("community_direct_message")?.emailEnabled).toBe(true);
    // Every type is still in the app.
    expect([...listed.values()].every((item) => item.appEnabled)).toBe(true);
    await runtime.close();
  });
});

describe("one-click unsubscribe", () => {
  it("turns off the kind of email the link came in, once, and can be undone", async () => {
    const { runtime, world, clock, learner, emailsTo, preferences, post } =
      await setUp();
    const ana = await learner("ana@example.com");
    const mention = () =>
      createLearnerNotification(
        runtime.db,
        ana.target,
        {
          type: "community_mention",
          title: "You were mentioned",
          body: "Someone mentioned you.",
          href: "/dashboard",
        },
        clock,
      );
    await mention();
    const [email] = await emailsTo(ana.email);
    expect(email!.headers).toMatchObject({
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    const token = tokenOf(email);
    // The same link is in the email's footer.
    expect(email!.html).toContain(`/unsubscribe/${token}`);
    expect(email!.html).toContain("Unsubscribe from these emails");

    // A mailbox provider's one-click POST: a form body, no session.
    const first = await post(world.schoolA.publicId, "unsubscribe", token);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      status: "unsubscribed",
      schoolName: "School A",
      scope: "type",
      type: "community_mention",
      changedTypes: ["community_mention"],
    });
    const after = await preferences(ana.cookie);
    expect(after.get("community_mention")).toEqual({
      type: "community_mention",
      appEnabled: true,
      emailEnabled: false,
    });
    expect(after.get("community_reply")?.emailEnabled).toBe(true);
    // Clicking again changes nothing.
    const again = await post(world.schoolA.publicId, "unsubscribe", token);
    expect((again.body as { changedTypes: string[] }).changedTypes).toEqual([]);
    // The next mention is in the app only.
    await mention();
    expect(await emailsTo(ana.email)).toHaveLength(1);

    // Undo.
    const undo = await post(world.schoolA.publicId, "resubscribe", token, {});
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({ status: "resubscribed", types: ["community_mention"] });
    expect((await preferences(ana.cookie)).get("community_mention")?.emailEnabled).toBe(
      true,
    );
    await runtime.close();
  });

  it("refuses a link for another school, a changed link and a junk one", async () => {
    const { runtime, world, learner, post } = await setUp();
    const ana = await learner("ana@example.com");
    const token = signUnsubscribeToken({ ...ana.target, scope: "community_reply" })!;
    expect((await post(world.schoolB.publicId, "unsubscribe", token)).status).toBe(400);
    const widened = token.replace(".community_reply.", ".all.");
    expect((await post(world.schoolA.publicId, "unsubscribe", widened)).status).toBe(
      400,
    );
    expect((await post(world.schoolA.publicId, "unsubscribe", "junk")).status).toBe(
      400,
    );
    expect(
      (await post(world.schoolA.publicId, "resubscribe", widened, {})).status,
    ).toBe(400);
    expect((await post("sch_missing", "unsubscribe", token)).status).toBe(404);
    // A valid signature for an account that is not in the school.
    const stranger = signUnsubscribeToken({
      schoolId: world.schoolA.id,
      schoolAccountId: "01a20241-aa11-7f9b-9b13-22f8a71f81e5",
      scope: "community_reply",
    })!;
    expect((await post(world.schoolA.publicId, "unsubscribe", stranger)).status).toBe(
      404,
    );
    await runtime.close();
  });

  it("turns all community email off from a digest, and back on as it was", async () => {
    const { runtime, world, clock, learner, emailsTo, preferences, post } =
      await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    await createLearnerNotification(
      runtime.db,
      ana.target,
      { type: "community_reply", title: "New reply", body: "Bo replied.", href: null },
      clock,
    );
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const [digest] = await emailsTo(ana.email);
    const token = tokenOf(digest);
    expect(token).toContain(".all.");
    expect(digest!.html).toContain("Unsubscribe from community emails");

    const done = await post(world.schoolA.publicId, "unsubscribe", token);
    expect(done.status).toBe(200);
    const body = done.body as {
      scope: string;
      type: string | null;
      changedTypes: string[];
    };
    expect(body.scope).toBe("all");
    expect(body.type).toBeNull();
    // Only what was on is reported, so the undo restores exactly that.
    expect(body.changedTypes).not.toContain("community_post_created");
    expect(body.changedTypes).toContain("community_reply");
    const off = await preferences(ana.cookie);
    for (const type of LEARNER_NOTIFICATION_TYPES) {
      expect(off.get(type)).toEqual({ type, appEnabled: true, emailEnabled: false });
    }
    const undo = await post(world.schoolA.publicId, "resubscribe", token, {
      types: body.changedTypes,
    });
    expect(undo.status).toBe(200);
    const restored = await preferences(ana.cookie);
    expect(restored.get("community_reply")?.emailEnabled).toBe(true);
    expect(restored.get("community_mention")?.emailEnabled).toBe(true);
    expect(restored.get("community_post_created")?.emailEnabled).toBe(false);
    await runtime.close();
  });
});

describe("digests on a busy day", () => {
  it("still go out after new posts have used broadcast's share of the cap", async () => {
    const previous = process.env.BILLING_MODE;
    process.env.BILLING_MODE = "cloud";
    try {
      const { runtime, world, clock, learner, emailsTo } = await setUp("cloud");
      const people = [];
      for (const email of ["ana@example.com", "ben@example.com", "cy@example.com"]) {
        const person = await learner(email);
        await updateLearnerNotificationSettings(
          runtime.db,
          person.target,
          "daily",
          clock,
        );
        await createLearnerNotification(
          runtime.db,
          person.target,
          {
            type: "community_reply",
            title: "New reply",
            body: "Bo replied.",
            href: null,
          },
          clock,
        );
        people.push(person);
      }
      clock.advance(DAY);
      // A busy morning: direct mail's share of the day's cap is used up.
      const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
      await runtime.db.insert(schema.rateLimitEvents).values(
        Array.from({ length: Math.floor(cap * 0.9) }, () => ({
          id: uuidv7(clock),
          schoolId: world.schoolA.id,
          userId: "system",
          scope: "platform_mail",
          action: "notifications",
          subjectId: world.schoolA.id,
          fingerprint: null,
          createdAt: clock.now(),
        })),
      );
      // New posts and mentions are held back now…
      const instant = await learner("dee@example.com");
      await createLearnerNotification(
        runtime.db,
        instant.target,
        { type: "community_mention", title: "Mentioned", body: "Hi.", href: null },
        clock,
      );
      expect(await emailsTo(instant.email)).toEqual([]);
      // …but every digest still goes out, in one pass.
      expect(await processNotificationDigests(runtime.db, clock)).toEqual({
        sent: 3,
        held: 0,
      });
      for (const person of people) expect(await emailsTo(person.email)).toHaveLength(1);
      await runtime.close();
    } finally {
      if (previous === undefined) delete process.env.BILLING_MODE;
      else process.env.BILLING_MODE = previous;
    }
  });
});
