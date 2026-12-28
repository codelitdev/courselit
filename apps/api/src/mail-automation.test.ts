import { describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { queueSendLitContactSync } from "./contacts.js";
import { dispatch } from "./dispatch.js";
import {
  notifySectionUnlocked,
  oldestPerLearner,
  processDripEmails,
} from "./drip-emails.js";
import { upsertLearnerMembership } from "./learner-memberships.js";
import {
  processNextIntegrationJob,
  type SendLitOperations,
} from "./integration-provisioning.js";
import { fromSendLitTrigger, MailEventName, toSendLitTrigger } from "./mail-triggers.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const sendLitConfig = {
  server: "http://sendlit.test",
  provisioningApiKey: "provisioning-key",
};

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const now = clock.now();
  await runtime.db.insert(schema.schoolIntegrations).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    provider: "sendlit",
    server: sendLitConfig.server,
    externalId: world.schoolA.publicId,
    remoteTeamId: "team_a",
    encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
    status: "ready",
    createdAt: now,
    updatedAt: now,
  });
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const created = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: { kind: "course", title: "Automation course", slug: "automation-course" },
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  await ensureLiveLesson(runtime, productId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });
  return { clock, runtime, world, adminHeaders, productId };
}

async function grantMembership(
  runtime: Awaited<ReturnType<typeof setUp>>["runtime"],
  adminHeaders: Record<string, string>,
  productId: string,
) {
  const granted = await dispatch(runtime, {
    method: "POST",
    path: "/v1/memberships",
    headers: adminHeaders,
    body: { productId, email: "buyer@example.com", name: "Buyer" },
  });
  expect(granted.status).toBe(201);
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.email, "buyer@example.com"));
  return account!;
}

describe("mail triggers", () => {
  it("stores CourseLit triggers as custom events and reads them back", () => {
    const stored = toSendLitTrigger({
      triggerType: "product:purchased",
      triggerData: "prd_1",
    });
    expect(stored).toEqual({
      triggerType: "event:custom",
      triggerData: "product purchased",
      triggerFilter: {
        aggregator: "and",
        filters: [{ key: "productId", condition: "is", value: "prd_1" }],
      },
    });
    expect(fromSendLitTrigger(stored)).toMatchObject({
      triggerType: "product:purchased",
      triggerData: "prd_1",
    });

    const anyCommunity = toSendLitTrigger({
      triggerType: "community:left",
      triggerData: "",
    });
    expect(anyCommunity).toMatchObject({
      triggerType: "event:custom",
      triggerData: "community left",
      triggerFilter: null,
    });
    expect(fromSendLitTrigger(anyCommunity)).toMatchObject({
      triggerType: "community:left",
      triggerData: null,
    });

    expect(toSendLitTrigger({ triggerType: "tag:added", triggerData: "vip" })).toEqual({
      triggerType: "tag:added",
      triggerData: "vip",
    });
    // A filter CourseLit can't represent stays a plain custom event.
    const custom = {
      triggerType: "event:custom",
      triggerData: "product purchased",
      triggerFilter: {
        aggregator: "and",
        filters: [{ key: "price", condition: "gt", value: 10 }],
      },
    };
    expect(fromSendLitTrigger(custom)).toEqual(custom);
  });
});

describe("membership events", () => {
  it("reports a product purchase to the mailing service once the contact has synced", async () => {
    const { runtime, clock, adminHeaders, productId, world } = await setUp();
    const account = await grantMembership(runtime, adminHeaders, productId);

    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
          eq(schema.integrationOutboxJobs.type, "track_sendlit_event"),
        ),
      );
    expect(job?.payload).toMatchObject({
      schoolAccountId: account.id,
      eventName: "product purchased",
      properties: {
        productId,
        productTitle: "Automation course",
        productType: "course",
        includedInPlan: false,
      },
    });

    // Only the event job is due, so the worker picks it.
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ status: "done" })
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
          inArray(schema.integrationOutboxJobs.type, [
            "sync_sendlit_contact",
            "send_school_email",
          ]),
        ),
      );

    const tracked: unknown[] = [];
    const operations: SendLitOperations = {
      provisionTeam: async () => {
        throw new Error("unexpected");
      },
      rotateKey: async () => {
        throw new Error("unexpected");
      },
      trackEvent: async (_key, input) => {
        tracked.push(input);
        return {
          eventId: "evt_1",
          contactId: "cnt_1",
          duplicate: false,
          contactCreated: false,
        };
      },
    };

    // No contact yet: the job waits instead of creating one.
    await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      operations,
      sendLitConfig,
    );
    expect(tracked).toHaveLength(0);
    const [waiting] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.id, job!.id));
    expect(waiting?.status).toBe("pending");

    await runtime.db
      .update(schema.schoolAccounts)
      .set({ sendlitContactId: "cnt_1", contactActivatedAt: clock.now() })
      .where(eq(schema.schoolAccounts.id, account.id));
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: clock.now() })
      .where(eq(schema.integrationOutboxJobs.id, job!.id));
    await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      operations,
      sendLitConfig,
    );
    expect(tracked).toEqual([
      expect.objectContaining({
        contactId: "cnt_1",
        eventName: "product purchased",
        idempotencyKey: job!.id,
        properties: expect.objectContaining({ productId }),
      }),
    ]);
    const [done] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.id, job!.id));
    expect(done?.status).toBe("done");
    await runtime.close();
  });

  it("waits for the learner's queued contact sync, so the checkout opt-in lands first", async () => {
    const { runtime, clock, adminHeaders, productId, world } = await setUp();
    try {
      const account = await grantMembership(runtime, adminHeaders, productId);
      // The learner is already a contact, but a sync carrying their new
      // subscription is still queued; it isn't due yet, so the worker picks
      // the event first.
      await runtime.db
        .update(schema.schoolAccounts)
        .set({ sendlitContactId: "cnt_1", contactActivatedAt: clock.now() })
        .where(eq(schema.schoolAccounts.id, account.id));
      await runtime.db
        .update(schema.integrationOutboxJobs)
        .set({ status: "done" })
        .where(
          and(
            eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
            eq(schema.integrationOutboxJobs.type, "send_school_email"),
          ),
        );
      await queueSendLitContactSync(runtime.db, {
        schoolId: world.schoolA.id,
        schoolAccountId: account.id,
        subscribed: true,
        reason: "checkout_opt_in",
        clock,
      });
      const later = new Date(clock.now().getTime() + 60 * 60 * 1000);
      await runtime.db
        .update(schema.integrationOutboxJobs)
        .set({ status: "pending", nextAttemptAt: later })
        .where(
          and(
            eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
            eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          ),
        );
      const [syncJob] = await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(
          and(
            eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
            eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          ),
        );
      expect(syncJob).toBeDefined();
      const [job] = await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(
          and(
            eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
            eq(schema.integrationOutboxJobs.type, "track_sendlit_event"),
          ),
        );

      const tracked: unknown[] = [];
      const operations: SendLitOperations = {
        provisionTeam: async () => {
          throw new Error("unexpected");
        },
        rotateKey: async () => {
          throw new Error("unexpected");
        },
        trackEvent: async (_key, input) => {
          tracked.push(input);
          return {
            eventId: "evt_1",
            contactId: "cnt_1",
            duplicate: false,
            contactCreated: false,
          };
        },
      };
      const run = () =>
        processNextIntegrationJob(
          runtime.db,
          clock,
          runtime.logger,
          operations,
          sendLitConfig,
        );

      await run();
      expect(tracked).toHaveLength(0);
      const [waiting] = await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.id, job!.id));
      expect(waiting?.status).toBe("pending");
      expect(waiting?.lastError).toContain("Contact sync is still queued");

      // Once the sync has run, the event goes out.
      await runtime.db
        .update(schema.integrationOutboxJobs)
        .set({ status: "done" })
        .where(eq(schema.integrationOutboxJobs.id, syncJob!.id));
      await runtime.db
        .update(schema.integrationOutboxJobs)
        .set({ nextAttemptAt: clock.now() })
        .where(eq(schema.integrationOutboxJobs.id, job!.id));
      await run();
      expect(tracked).toEqual([
        expect.objectContaining({ contactId: "cnt_1", eventName: "product purchased" }),
      ]);
    } finally {
      await runtime.close();
    }
  });

  it("drops an event after a week if the learner never becomes a contact", async () => {
    const { runtime, adminHeaders, productId, world } = await setUp();
    await grantMembership(runtime, adminHeaders, productId);
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ status: "done" })
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
          inArray(schema.integrationOutboxJobs.type, [
            "sync_sendlit_contact",
            "send_school_email",
          ]),
        ),
      );
    const tracked: unknown[] = [];
    const operations: SendLitOperations = {
      provisionTeam: async () => {
        throw new Error("unexpected");
      },
      rotateKey: async () => {
        throw new Error("unexpected");
      },
      trackEvent: async (_key, input) => {
        tracked.push(input);
        return {
          eventId: "evt_1",
          contactId: "cnt_1",
          duplicate: false,
          contactCreated: false,
        };
      },
    };
    const later = freezeRuntimeClock(new Date("2026-03-09T00:00:00.000Z"));
    await processNextIntegrationJob(
      runtime.db,
      later,
      runtime.logger,
      operations,
      sendLitConfig,
    );
    expect(tracked).toHaveLength(0);
    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "track_sendlit_event"));
    expect(job?.status).toBe("done");
    await runtime.close();
  });
});

async function dripSection(
  runtime: Awaited<ReturnType<typeof setUp>>["runtime"],
  adminHeaders: Record<string, string>,
  productId: string,
  extra: Record<string, unknown> = {},
  options: { lessonStatus?: "draft" | "published" } = {},
) {
  const createdSection = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/sections`,
    headers: adminHeaders,
    body: { title: "Week 2" },
  });
  const sectionId = (createdSection.body as { id: string }).id;
  const updated = await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/sections/${sectionId}`,
    headers: adminHeaders,
    body: {
      dripEnabled: true,
      dripType: "relative-date",
      dripDelaySeconds: 86_400,
      ...extra,
    },
  });
  expect(updated.status).toBe(200);
  const lesson = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/lessons`,
    headers: adminHeaders,
    body: {
      title: "Week 2 lesson",
      sectionId,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
      },
      status: options.lessonStatus ?? "published",
    },
  });
  expect(lesson.status).toBe(201);
  return {
    sectionId,
    lessonId: (lesson.body as { id: string }).id,
    section: updated.body as { dripEmailEnabled: boolean },
  };
}

async function queuedEmails(runtime: Awaited<ReturnType<typeof setUp>>["runtime"]) {
  const jobs = await runtime.db
    .select({ payload: schema.integrationOutboxJobs.payload })
    .from(schema.integrationOutboxJobs)
    .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
  return jobs.map(
    (job) =>
      job.payload as {
        to: string;
        subject: string;
        html: string;
        stream: string;
        fromName?: string;
        headers?: Record<string, string>;
      },
  );
}

async function unlockNotifications(
  runtime: Awaited<ReturnType<typeof setUp>>["runtime"],
) {
  return runtime.db
    .select()
    .from(schema.notifications)
    .where(eq(schema.notifications.type, "course_section_unlocked"));
}

const beforeUnlock = () => freezeRuntimeClock(new Date("2026-03-01T12:00:00.000Z"));
const afterUnlock = () => freezeRuntimeClock(new Date("2026-03-02T01:00:00.000Z"));

/** Gives the learner a second way into the product, as a community plan does. */
async function includeInPlan(
  runtime: Awaited<ReturnType<typeof setUp>>["runtime"],
  input: { schoolId: string; schoolAccountId: string; productId: string; clock: Clock },
) {
  const member = { schoolId: input.schoolId, schoolAccountId: input.schoolAccountId };
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, input.schoolId));
  const parent = await upsertLearnerMembership(
    runtime.db,
    {
      ...member,
      entityType: "community",
      entityId: community!.publicId,
      status: "active",
    },
    input.clock,
  );
  return upsertLearnerMembership(
    runtime.db,
    {
      ...member,
      entityType: "product",
      entityId: input.productId,
      status: "active",
      isIncludedInPlan: true,
      parentMembershipId: parent.id,
      paymentPlanId: "pln_community",
    },
    input.clock,
  );
}

describe("getting a product a second way (#1381)", () => {
  it("doesn't start the product's sequences again while the learner has access", async () => {
    const { runtime, clock, world, adminHeaders, productId } = await setUp();
    try {
      const purchases = async () =>
        (
          await runtime.db
            .select({ payload: schema.integrationOutboxJobs.payload })
            .from(schema.integrationOutboxJobs)
            .where(eq(schema.integrationOutboxJobs.type, "track_sendlit_event"))
        ).filter(
          (job) =>
            (job.payload as { eventName: string }).eventName ===
            MailEventName.PRODUCT_PURCHASED,
        ).length;
      const account = await grantMembership(runtime, adminHeaders, productId);
      expect(await purchases()).toBe(1);

      const included = await includeInPlan(runtime, {
        schoolId: world.schoolA.id,
        schoolAccountId: account.id,
        productId,
        clock,
      });
      expect(included.status).toBe("active");
      expect(await purchases()).toBe(1);

      // Once no access is left, getting it back is a new start.
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status: "expired" })
        .where(eq(schema.learnerMemberships.entityId, productId));
      await grantMembership(runtime, adminHeaders, productId);
      expect(await purchases()).toBe(2);
    } finally {
      await runtime.close();
    }
  });
});

describe("section unlock notifications", () => {
  it("turns on when a section starts dripping and tells each learner once", async () => {
    const { runtime, world, adminHeaders, productId } = await setUp();
    const { section } = await dripSection(runtime, adminHeaders, productId);
    expect(section.dripEmailEnabled).toBe(true);
    await grantMembership(runtime, adminHeaders, productId);
    // It goes out as platform mail: the school's mailing team isn't needed.
    await runtime.db
      .delete(schema.schoolIntegrations)
      .where(eq(schema.schoolIntegrations.schoolId, world.schoolA.id));
    const before = (await queuedEmails(runtime)).length;

    expect(await processDripEmails(runtime.db, beforeUnlock())).toBe(0);
    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);

    const [notification] = await unlockNotifications(runtime);
    expect(notification).toMatchObject({
      title: "New section unlocked",
      body: "“Week 2” is now open in Automation course.",
      href: `/dashboard/courses/${productId}`,
    });
    const emails = (await queuedEmails(runtime)).slice(before);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      to: "buyer@example.com",
      stream: "notifications",
      fromName: "School A",
    });
    expect(emails[0]!.subject).toStartWith("A new section of Automation course is open");
    expect(emails[0]!.html).toContain("Continue learning");
    expect(emails[0]!.html).toContain("“Week 2” is now open in Automation course.");
    expect(emails[0]!.headers?.["List-Unsubscribe"]).toContain("course_section_unlocked");
    // Learner mail carries the CourseLit badge unless the plan removes it.
    expect(emails[0]!.html).toContain("CourseLit");

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);
    expect(await unlockNotifications(runtime)).toHaveLength(1);
    await runtime.close();
  });

  it("saves the claim, the notification and its email together", async () => {
    const { runtime, adminHeaders, productId } = await setUp();
    await dripSection(runtime, adminHeaders, productId);
    await grantMembership(runtime, adminHeaders, productId);
    const before = (await queuedEmails(runtime)).length;

    // Stopped right after the email was queued: nothing of it stays behind.
    await processDripEmails(runtime.db, afterUnlock(), {
      notify: async (...args) => {
        await notifySectionUnlocked(...args);
        throw new Error("worker stopped");
      },
    }).catch(() => undefined);
    expect(await unlockNotifications(runtime)).toHaveLength(0);
    expect(await queuedEmails(runtime)).toHaveLength(before);
    expect(await runtime.db.select().from(schema.sectionDripEmailDeliveries)).toHaveLength(0);

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);
    expect(await unlockNotifications(runtime)).toHaveLength(1);
    expect(await queuedEmails(runtime)).toHaveLength(before + 1);
    await runtime.close();
  });

  it("tells a learner with two kinds of access once (#1386)", async () => {
    const { runtime, clock, world, adminHeaders, productId } = await setUp();
    try {
      await dripSection(runtime, adminHeaders, productId, {
        dripType: "exact-date",
        dripDelaySeconds: null,
        dripAt: "2026-03-02T00:00:00.000Z",
      });
      const account = await grantMembership(runtime, adminHeaders, productId);
      await includeInPlan(runtime, {
        schoolId: world.schoolA.id,
        schoolAccountId: account.id,
        productId,
        clock,
      });
      const mine = await runtime.db
        .select()
        .from(schema.learnerMemberships)
        .where(
          and(
            eq(schema.learnerMemberships.schoolAccountId, account.id),
            eq(schema.learnerMemberships.entityType, "product"),
          ),
        );
      expect(mine.map((row) => row.status)).toEqual(["active", "active"]);

      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);
      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);

      // Losing the access they were told through doesn't tell them again.
      const [delivery] = await runtime.db
        .select()
        .from(schema.sectionDripEmailDeliveries);
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status: "expired" })
        .where(eq(schema.learnerMemberships.id, delivery!.membershipId));
      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);
      expect(await unlockNotifications(runtime)).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("waits until the course is live and the section has a lesson (#1386)", async () => {
    const { runtime, adminHeaders, productId } = await setUp();
    try {
      const { lessonId } = await dripSection(
        runtime,
        adminHeaders,
        productId,
        {},
        { lessonStatus: "draft" },
      );
      await grantMembership(runtime, adminHeaders, productId);
      const set = async (path: string, status: string) =>
        expect(
          (
            await dispatch(runtime, {
              method: "PATCH",
              path,
              headers: adminHeaders,
              body: { status },
            })
          ).status,
        ).toBe(200);

      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);
      await set(`/v1/lessons/${lessonId}`, "published");
      await set(`/v1/products/${productId}`, "draft");
      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);
      expect(await unlockNotifications(runtime)).toHaveLength(0);

      await set(`/v1/products/${productId}`, "published");
      expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);
    } finally {
      await runtime.close();
    }
  });

  it("is written in the school's learner language", async () => {
    const { runtime, world, adminHeaders, productId } = await setUp();
    await runtime.db
      .update(schema.schools)
      .set({ locale: "de" })
      .where(eq(schema.schools.id, world.schoolA.id));
    await dripSection(runtime, adminHeaders, productId);
    await grantMembership(runtime, adminHeaders, productId);
    const before = (await queuedEmails(runtime)).length;

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);
    const [notification] = await unlockNotifications(runtime);
    expect(notification).toMatchObject({
      title: "Neuer Abschnitt freigeschaltet",
      body: "„Week 2“ ist jetzt in Automation course verfügbar.",
    });
    const [email] = (await queuedEmails(runtime)).slice(before);
    expect(email!.subject).toStartWith("Ein neuer Abschnitt von Automation course ist verfügbar");
    expect(email!.html).toContain("Weiterlernen");
    await runtime.close();
  });

  it("sends nothing while off, and only for unlocks after it is turned on", async () => {
    const { runtime, adminHeaders, productId } = await setUp();
    const { sectionId, section } = await dripSection(runtime, adminHeaders, productId, {
      dripEmailEnabled: false,
    });
    expect(section.dripEmailEnabled).toBe(false);
    await grantMembership(runtime, adminHeaders, productId);

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);

    // Turned on after the learner's section opened: they aren't told late.
    const later = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const turnedOn = await dispatch(
      { ...runtime, clock: later },
      {
        method: "PATCH",
        path: `/v1/sections/${sectionId}`,
        headers: adminHeaders,
        body: { dripEmailEnabled: true },
      },
    );
    expect(turnedOn.body).toMatchObject({ dripEmailEnabled: true });
    expect(await processDripEmails(runtime.db, later)).toBe(0);
    expect(await unlockNotifications(runtime)).toHaveLength(0);
    await runtime.close();
  });

  it("doesn't tell a learner about a section that was open when they joined", async () => {
    const { runtime, adminHeaders, productId } = await setUp();
    await dripSection(runtime, adminHeaders, productId, {
      dripType: "exact-date",
      dripDelaySeconds: null,
      dripAt: "2026-03-01T06:00:00.000Z",
    });
    const joinedLater = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
    await grantMembership({ ...runtime, clock: joinedLater }, adminHeaders, productId);

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(0);
    expect(await unlockNotifications(runtime)).toHaveLength(0);
    await runtime.close();
  });

  it("follows the learner's notification settings", async () => {
    const { runtime, world, adminHeaders, productId } = await setUp();
    await dripSection(runtime, adminHeaders, productId);
    const account = await grantMembership(runtime, adminHeaders, productId);
    const now = new Date();
    await runtime.db.insert(schema.learnerNotificationPreferences).values({
      id: uuidv7(),
      schoolId: world.schoolA.id,
      schoolAccountId: account.id,
      type: "course_section_unlocked",
      appEnabled: true,
      emailEnabled: false,
      createdAt: now,
      updatedAt: now,
    });
    const before = (await queuedEmails(runtime)).length;

    expect(await processDripEmails(runtime.db, afterUnlock())).toBe(1);
    expect(await unlockNotifications(runtime)).toHaveLength(1);
    expect((await queuedEmails(runtime)).slice(before)).toHaveLength(0);
    await runtime.close();
  });
});

describe("oldestPerLearner", () => {
  const row = (id: string, schoolAccountId: string, day: number) => ({
    membership: { id, schoolAccountId, createdAt: new Date(Date.UTC(2026, 2, day)) },
  });
  const ids = (...rows: ReturnType<typeof row>[]) =>
    oldestPerLearner(rows).map((kept) => kept.membership.id);

  it("keeps one membership per learner, the oldest", () => {
    expect(ids(row("b", "ana", 5), row("a", "ana", 2), row("c", "ben", 9))).toEqual([
      "a",
      "c",
    ]);
    expect(ids()).toEqual([]);
  });

  it("picks the same one whatever the order when both are equally old", () => {
    expect(ids(row("b", "ana", 5), row("a", "ana", 5))).toEqual(["a"]);
    expect(ids(row("a", "ana", 5), row("b", "ana", 5))).toEqual(["a"]);
  });
});
