import { describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { LEARNER_LOCALES, createLearnerTranslator } from "@courselit/learner-i18n";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import {
  DIGEST_DUE_AFTER_MS,
  DIGEST_ITEM_MAX_AGE_MS,
  DIGEST_NOTIFICATION_TYPES,
  holdsForDigest,
  isDigestDue,
  partitionDigestItems,
  processNotificationDigests,
  updateLearnerNotificationSettings,
} from "./notification-digest.js";
import {
  createLearnerNotification,
  LEARNER_NOTIFICATION_TYPES,
  updateLearnerNotificationPreference,
} from "./notifications.js";
import { createPgliteRuntime } from "./runtime.js";
import {
  PLATFORM_MAIL_DAILY_CAPS,
  type SendSchoolEmailPayload,
} from "./school-emails.js";
import { MAIL_LIMIT_NOTIFICATION_TYPE } from "./platform-mail-held.js";
import { seedWorld } from "./seed.js";
import { signUpLearner } from "./test-learner-auth.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("digest rules", () => {
  it("holds only community activity, and only for learners on the digest", () => {
    expect(holdsForDigest("community_reply", "daily")).toBe(true);
    expect(holdsForDigest("community_post_created", "daily")).toBe(true);
    expect(holdsForDigest("community_reply", "instant")).toBe(false);
    // Decisions about the learner's own access are always emailed at once.
    expect(holdsForDigest("community_membership_granted", "daily")).toBe(false);
    expect(holdsForDigest("community_membership_rejected", "daily")).toBe(false);
    // Every held type is a learner notification type.
    for (const type of DIGEST_NOTIFICATION_TYPES) {
      expect(LEARNER_NOTIFICATION_TYPES as readonly string[]).toContain(type);
    }
  });

  it("is due about a day after the last digest, and at once with none", () => {
    const now = new Date("2026-05-02T10:00:00.000Z");
    expect(isDigestDue(null, now)).toBe(true);
    expect(isDigestDue(new Date(now.getTime() - DAY), now)).toBe(true);
    expect(isDigestDue(new Date(now.getTime() - DIGEST_DUE_AFTER_MS), now)).toBe(true);
    // An hourly pass that started a little later than yesterday's still
    // sends at the same hour.
    expect(isDigestDue(new Date(now.getTime() - DAY + 60_000), now)).toBe(true);
    expect(isDigestDue(new Date(now.getTime() - 12 * HOUR), now)).toBe(false);
  });

  it("drops items whose email the learner has since turned off", () => {
    const items = [
      { id: "1", type: "community_reply" },
      { id: "2", type: "community_post_liked" },
      { id: "3", type: "community_reply" },
    ];
    expect(partitionDigestItems(items, new Set(["community_reply"]))).toEqual({
      included: [items[1]],
      dropped: [items[0], items[2]],
    });
    expect(partitionDigestItems(items, new Set())).toEqual({
      included: items,
      dropped: [],
    });
  });

  it("has the digest email and settings text in every learner language", () => {
    for (const locale of LEARNER_LOCALES) {
      const { t } = createLearnerTranslator(locale);
      for (const key of ["subject", "open", "button"] as const) {
        expect(t(`emails.notificationDigest.${key}`)).not.toContain(
          "notificationDigest",
        );
      }
      expect(t("emails.notificationDigest.intro", { count: 2 })).toContain("2");
      expect(t("emails.notificationDigest.more", { count: 3 })).toContain("3");
      for (const key of [
        "emailDeliveryTitle",
        "emailDeliveryBody",
        "emailDeliveryInstant",
        "emailDeliveryInstantHint",
        "emailDeliveryDaily",
        "emailDeliveryDailyHint",
      ] as const) {
        expect(t(`account.notifications.${key}`)).not.toContain("emailDelivery");
      }
    }
  });
});

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  let at = new Date("2026-05-01T09:30:00.000Z").getTime();
  const clock: Clock & { advance(ms: number): void } = {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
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
  const notify = (
    target: { schoolId: string; schoolAccountId: string },
    type: string,
    title: string,
    href: string | null = `/dashboard/s/spc_1/${title.replace(/\W+/g, "-")}`,
  ) =>
    createLearnerNotification(
      runtime.db,
      target,
      { type, title, body: `${title} body.`, href },
      clock,
    );
  const emailsTo = async (email: string) => {
    const jobs = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
    return jobs
      .map((job) => job.payload as SendSchoolEmailPayload)
      .filter((payload) => payload.to === email);
  };
  return { clock, runtime, world, learner, notify, emailsTo };
}

describe("daily notification digest", () => {
  it("keeps instant emails as the default", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");

    const read = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/notification-settings",
      headers: { cookie: ana.cookie },
    });
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ emailDelivery: "instant" });

    await notify(ana.target, "community_reply", "New reply");
    expect(await emailsTo(ana.email)).toHaveLength(1);
    expect(
      await runtime.db.select().from(schema.learnerNotificationDigestItems),
    ).toEqual([]);
    clock.advance(2 * DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toHaveLength(1);
    await runtime.close();
  });

  it("validates the choice", async () => {
    const { runtime, learner } = await setUp();
    const ana = await learner("ana@example.com");
    const bad = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/learner/notification-settings",
      headers: { cookie: ana.cookie },
      body: { emailDelivery: "weekly" },
    });
    expect(bad.status).toBe(400);
    const anonymous = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/notification-settings",
      headers: {},
    });
    expect(anonymous.status).toBe(401);
    await runtime.close();
  });

  it("sends one digest a day with what the learner got since the last one", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    const ben = await learner("ben@example.com");
    const saved = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/learner/notification-settings",
      headers: { cookie: ana.cookie },
      body: { emailDelivery: "daily" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ emailDelivery: "daily" });

    // New-post email is off by default; Ana turned it on.
    await updateLearnerNotificationPreference(
      runtime.db,
      ana.target,
      "community_post_created",
      true,
      true,
      clock,
    );
    // Community activity waits for the digest; the in-app feed is unchanged.
    await notify(ana.target, "community_post_created", "New space post");
    clock.advance(60_000);
    await notify(ana.target, "community_reply", "New reply");
    // Membership decisions still go out at once.
    await notify(ana.target, "community_membership_granted", "Approved", null);
    // A learner on instant emails is not affected.
    await notify(ben.target, "community_reply", "New reply");
    expect((await emailsTo(ana.email)).map((email) => email.subject)).toEqual([
      "Approved | School A",
    ]);
    expect(await emailsTo(ben.email)).toHaveLength(1);
    const feed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/notifications",
      headers: { cookie: ana.cookie },
    });
    expect((feed.body as { items: unknown[] }).items).toHaveLength(3);

    // The first digest waits a day from choosing it.
    clock.advance(12 * HOUR);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toHaveLength(1);

    clock.advance(12 * HOUR);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const emails = await emailsTo(ana.email);
    expect(emails).toHaveLength(2);
    const digest = emails[1]!;
    expect(digest.subject).toBe("Your daily community digest | School A");
    expect(digest.fromName).toContain("School A");
    expect(digest.idempotencyKey).toStartWith("notification-digest:");
    expect(digest.text).toContain("Here are 2 updates");
    expect(digest.text.indexOf("New space post")).toBeLessThan(
      digest.text.indexOf("New reply"),
    );
    expect(digest.html).toContain("/dashboard/s/spc_1/New-reply");
    expect(digest.html).toContain("/dashboard/account/notifications");
    expect(digest.text).not.toContain("Approved");

    // A rerun, even a day later with nothing new, sends nothing more.
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toHaveLength(2);
    const items = await runtime.db.select().from(schema.learnerNotificationDigestItems);
    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.digestId)).size).toBe(1);
    expect(items.every((item) => item.included === true)).toBe(true);

    // New activity goes in the next day's digest, once.
    await notify(ana.target, "community_comment", "New comment");
    clock.advance(HOUR);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    const latest = (await emailsTo(ana.email)).at(-1)!;
    expect(latest.text).toContain("Here is 1 update");
    expect(latest.text).toContain("New comment");
    expect(latest.text).not.toContain("New reply");
    await runtime.close();
  });

  it("leaves out activity whose email is off", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    const offFor = async (type: string) => {
      const response = await dispatch(runtime, {
        method: "PATCH",
        path: `/v1/learner/notification-preferences/${type}`,
        headers: { cookie: ana.cookie },
        body: { appEnabled: true, emailEnabled: false },
      });
      expect(response.status).toBe(200);
    };
    // Off before the activity: never held.
    await offFor("community_post_liked");
    await notify(ana.target, "community_post_liked", "Post liked");
    expect(
      await runtime.db.select().from(schema.learnerNotificationDigestItems),
    ).toEqual([]);
    // Off after it was held: taken by the digest but not listed.
    await notify(ana.target, "community_reply", "New reply");
    await offFor("community_reply");
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toEqual([]);
    const [item] = await runtime.db
      .select()
      .from(schema.learnerNotificationDigestItems);
    expect(item!.digestId).not.toBeNull();
    expect(item!.included).toBe(false);
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toEqual([]);
    await runtime.close();
  });

  it("sends nothing to a digest learner with no new activity", async () => {
    const { runtime, learner, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    const before = await runtime.db.select().from(schema.learnerNotificationSettings);
    clock.advance(3 * DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);
    expect(await emailsTo(ana.email)).toEqual([]);
    expect(await runtime.db.select().from(schema.learnerNotificationSettings)).toEqual(
      before,
    );
    await runtime.close();
  });

  it("sends each item once when two passes run together", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    const ben = await learner("ben@example.com");
    for (const person of [ana, ben]) {
      await updateLearnerNotificationSettings(
        runtime.db,
        person.target,
        "daily",
        clock,
      );
      await notify(person.target, "community_reply", "New reply");
    }
    clock.advance(DAY);
    const [first, second] = await Promise.all([
      processNotificationDigests(runtime.db, clock, { batchSize: 1 }),
      processNotificationDigests(runtime.db, clock, { batchSize: 1 }),
    ]);
    expect(first!.sent + second!.sent).toBe(2);
    expect(await emailsTo(ana.email)).toHaveLength(1);
    expect(await emailsTo(ben.email)).toHaveLength(1);
    await runtime.close();
  });

  it("sends what is still waiting soon after going back to instant", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    await notify(ana.target, "community_reply", "New reply");
    clock.advance(HOUR);
    await updateLearnerNotificationSettings(runtime.db, ana.target, "instant", clock);
    await notify(ana.target, "community_comment", "New comment");
    expect(await emailsTo(ana.email)).toHaveLength(1);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const emails = await emailsTo(ana.email);
    expect(emails).toHaveLength(2);
    expect(emails[1]!.text).toContain("New reply");
    await runtime.close();
  });

  it("caps the list and counts the rest", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    // Like emails are off by default; Ana turned them on.
    await updateLearnerNotificationPreference(
      runtime.db,
      ana.target,
      "community_post_liked",
      true,
      true,
      clock,
    );
    for (let index = 0; index < 23; index += 1) {
      await notify(ana.target, "community_post_liked", `Like ${index}`);
      clock.advance(1_000);
    }
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const [digest] = await emailsTo(ana.email);
    expect(digest!.text).toContain("Here are 23 updates");
    expect(digest!.text).toContain("Like 19");
    expect(digest!.text).not.toContain("Like 20");
    expect(digest!.text).toContain("And 3 more updates.");
    await runtime.close();
  });

  it("is removed with the learner's account", async () => {
    const { runtime, learner, notify, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    await notify(ana.target, "community_reply", "New reply");
    await runtime.db
      .delete(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, ana.target.schoolAccountId));
    expect(
      await runtime.db.select().from(schema.learnerNotificationDigestItems),
    ).toEqual([]);
    expect(await runtime.db.select().from(schema.learnerNotificationSettings)).toEqual(
      [],
    );
    await runtime.close();
  });

  describe("over the school's daily notification email cap", () => {
    /** Uses up today's notification emails for School A, as a busy day would. */
    async function useUpNotificationCap(
      runtime: Awaited<ReturnType<typeof setUp>>["runtime"],
      schoolId: string,
      clock: Clock,
    ) {
      const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
      await runtime.db.insert(schema.rateLimitEvents).values(
        Array.from({ length: cap }, () => ({
          id: uuidv7(clock),
          schoolId,
          userId: "system",
          scope: "platform_mail",
          action: "notifications",
          subjectId: schoolId,
          fingerprint: null,
          createdAt: clock.now(),
        })),
      );
    }

    async function withCappedBilling<T>(run: () => Promise<T>): Promise<T> {
      const previous = process.env.BILLING_MODE;
      process.env.BILLING_MODE = "cloud";
      try {
        return await run();
      } finally {
        if (previous === undefined) delete process.env.BILLING_MODE;
        else process.env.BILLING_MODE = previous;
      }
    }

    it("keeps the items waiting and sends them in the next day's digest", async () => {
      await withCappedBilling(async () => {
        const { runtime, world, learner, notify, emailsTo, clock } = await setUp();
        const ana = await learner("ana@example.com");
        await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
        await notify(ana.target, "community_reply", "New reply");
        clock.advance(DAY);
        await useUpNotificationCap(runtime, world.schoolA.id, clock);

        // Held: no email, nothing taken, the clock stays put.
        const settingsBefore = await runtime.db
          .select()
          .from(schema.learnerNotificationSettings);
        expect(await processNotificationDigests(runtime.db, clock)).toEqual({
          sent: 0,
          held: 1,
        });
        expect(await emailsTo(ana.email)).toEqual([]);
        const [waiting] = await runtime.db
          .select()
          .from(schema.learnerNotificationDigestItems);
        expect(waiting!.digestId).toBeNull();
        expect(await runtime.db.select().from(schema.learnerNotificationSettings)).toEqual(
          settingsBefore,
        );
        // The owner is told; the count is kept.
        const notices = await runtime.db
          .select()
          .from(schema.notifications)
          .where(eq(schema.notifications.type, MAIL_LIMIT_NOTIFICATION_TYPE));
        expect(notices).toHaveLength(1);
        expect(notices[0]!.body).toContain("1 email about community activity");

        // More activity the same day joins the waiting items.
        await notify(ana.target, "community_comment", "New comment");
        clock.advance(HOUR);
        expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(0);

        // After midnight UTC the cap resets and one digest lists both.
        clock.advance(DAY);
        expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
        const [digest] = await emailsTo(ana.email);
        expect(digest!.text).toContain("Here are 2 updates");
        expect(digest!.text).toContain("New reply");
        expect(digest!.text).toContain("New comment");
        const items = await runtime.db.select().from(schema.learnerNotificationDigestItems);
        expect(items.every((item) => item.digestId && item.included)).toBe(true);
        await runtime.close();
      });
    });

    it("holds the rest of the school's learners in the same pass without retrying each", async () => {
      await withCappedBilling(async () => {
        const { runtime, world, learner, notify, clock } = await setUp();
        for (const email of ["ana@example.com", "ben@example.com", "cy@example.com"]) {
          const person = await learner(email);
          await updateLearnerNotificationSettings(runtime.db, person.target, "daily", clock);
          await notify(person.target, "community_reply", "New reply");
        }
        clock.advance(DAY);
        await useUpNotificationCap(runtime, world.schoolA.id, clock);
        expect(await processNotificationDigests(runtime.db, clock)).toEqual({
          sent: 0,
          held: 3,
        });
        const held = await runtime.db
          .select()
          .from(schema.rateLimitEvents)
          .where(eq(schema.rateLimitEvents.scope, "platform_mail_held"));
        expect(held).toHaveLength(1);
        await runtime.close();
      });
    });
  });

  it("leaves out waiting items whose email is now off by default and was never turned on", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    // Held before new-post email went off by default.
    await runtime.db.insert(schema.learnerNotificationDigestItems).values({
      id: uuidv7(clock),
      ...ana.target,
      notificationId: "ntf_old_default",
      type: "community_post_created",
      title: "New space post",
      body: "Someone posted in “General”.",
      href: null,
      createdAt: clock.now(),
    });
    // Off by default, but new-post email is not held any more.
    await notify(ana.target, "community_post_created", "Another post");
    await notify(ana.target, "community_reply", "New reply");
    clock.advance(DAY);
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const [digest] = await emailsTo(ana.email);
    expect(digest!.text).toContain("Here is 1 update");
    expect(digest!.text).not.toContain("General");
    expect(digest!.headers).toMatchObject({
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(digest!.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/.+\/unsubscribe\/u1\..+\.all\..+>$/);
    const items = await runtime.db.select().from(schema.learnerNotificationDigestItems);
    expect(items.map((item) => [item.type, item.included]).sort()).toEqual([
      ["community_post_created", false],
      ["community_reply", true],
    ]);
    await runtime.close();
  });

  it("leaves out items that waited longer than a week, so they never pile up", async () => {
    const { runtime, learner, notify, emailsTo, clock } = await setUp();
    const ana = await learner("ana@example.com");
    await updateLearnerNotificationSettings(runtime.db, ana.target, "daily", clock);
    await notify(ana.target, "community_reply", "Old reply");
    clock.advance(DIGEST_ITEM_MAX_AGE_MS + HOUR);
    await notify(ana.target, "community_comment", "Fresh comment");
    expect((await processNotificationDigests(runtime.db, clock)).sent).toBe(1);
    const [digest] = await emailsTo(ana.email);
    expect(digest!.text).toContain("Fresh comment");
    expect(digest!.text).not.toContain("Old reply");
    const items = await runtime.db.select().from(schema.learnerNotificationDigestItems);
    expect(items.every((item) => item.digestId !== null)).toBe(true);
    expect(
      items.map((item) => [item.title, item.included]).sort(),
    ).toEqual([
      ["Fresh comment", true],
      ["Old reply", false],
    ]);
    await runtime.close();
  });
});
