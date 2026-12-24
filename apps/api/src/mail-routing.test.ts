import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  assertTriggeredMailAllowed,
  rememberSignInAddress,
  TRIGGERED_MAIL_LIMITS,
} from "./mail-abuse-limits.js";
import { schoolSiteUrl } from "./membership-events.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { processNextSystemEmailJob } from "./integration-provisioning.js";
import {
  type NotificationEmailPriority,
  notificationCapLimit,
} from "./notification-email-policy.js";
import { queueSchoolEmails } from "./school-email-batch.js";
import {
  emailExpiry,
  notificationCapRemaining,
  PLATFORM_MAIL_DAILY_CAPS,
  platformMailTier,
  queueSchoolEmail,
} from "./school-emails.js";
import {
  heldMailNoticeBody,
  heldMailToday,
  MAIL_LIMIT_NOTIFICATION_TYPE,
} from "./platform-mail-held.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import { platformTeamApiKey } from "./system-mail.js";

const NOW = new Date("2026-03-01T10:00:00.000Z");
const previousMode = process.env.BILLING_MODE;

afterEach(() => {
  if (previousMode === undefined) delete process.env.BILLING_MODE;
  else process.env.BILLING_MODE = previousMode;
});

async function setup() {
  delete process.env.BILLING_MODE;
  let at = NOW;
  const clock = { now: () => at, set: (date: Date) => void (at = date) };
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  return { runtime, world, clock };
}

const email = (n: number) => ({
  to: `learner${n}@example.com`,
  subject: "Your receipt for Course",
  html: "<p>Thanks</p>",
  text: "Thanks",
  idempotencyKey: `test:${n}`,
});

async function jobs(runtime: Awaited<ReturnType<typeof setup>>["runtime"], schoolId: string) {
  return runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.type, "send_system_email"),
      ),
    );
}

describe("queueSchoolEmail", () => {
  it("always queues platform mail tagged with its stream, never the school's team", async () => {
    const { runtime, world, clock } = await setup();
    expect(await queueSchoolEmail(runtime.db, world.schoolA.id, email(1), clock, "sign_in")).toBe(
      "queued",
    );
    const [job] = await jobs(runtime, world.schoolA.id);
    expect(job).toMatchObject({ provider: "system", type: "send_system_email" });
    expect(job!.payload).toMatchObject({ stream: "sign_in" });
    await runtime.close();
  });

  it("signs learner mail with the school's name and staff mail with CourseLit's", async () => {
    const { runtime, world, clock } = await setup();
    await queueSchoolEmail(runtime.db, world.schoolA.id, email(1), clock, "sign_in");
    await queueSchoolEmail(runtime.db, world.schoolA.id, email(2), clock, "staff");
    const byStream = Object.fromEntries(
      (await jobs(runtime, world.schoolA.id)).map((job) => {
        const payload = job.payload as { stream: string; fromName?: string };
        return [payload.stream, payload.fromName];
      }),
    );
    expect(byStream).toEqual({ sign_in: "School A", staff: undefined });
    await runtime.close();
  });

  it("names the school in the subject, once", async () => {
    const { runtime, world, clock } = await setup();
    await queueSchoolEmail(runtime.db, world.schoolA.id, email(1), clock);
    await queueSchoolEmail(
      runtime.db,
      world.schoolA.id,
      { ...email(2), subject: "Sign in to School A" },
      clock,
    );
    const subjects = (await jobs(runtime, world.schoolA.id)).map(
      (job) => (job.payload as { subject: string }).subject,
    );
    expect(subjects.sort()).toEqual(["Sign in to School A", "Your receipt for Course | School A"]);
    await runtime.close();
  });

  it("skips notifications over the school's daily cap; they stay in-app (S22)", async () => {
    const { runtime, world, clock } = await setup();
    const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
    // Digests may use the whole cap (see the next test for the shares).
    for (let n = 0; n < cap; n += 1) {
      expect(
        await queueSchoolEmail(
          runtime.db,
          world.schoolB.id,
          email(n),
          clock,
          "notifications",
          "digest",
        ),
      ).toBe("queued");
    }
    expect(
      await queueSchoolEmail(
        runtime.db,
        world.schoolB.id,
        email(cap),
        clock,
        "notifications",
        "digest",
      ),
    ).toBe("skipped");
    const learnerJobs = (await jobs(runtime, world.schoolB.id)).filter(
      (job) => (job.payload as { stream: string }).stream !== "staff",
    );
    expect(learnerJobs).toHaveLength(cap);
    // Sign-in codes are never held back by the notification budget.
    expect(
      await queueSchoolEmail(runtime.db, world.schoolB.id, email(cap + 1), clock, "sign_in"),
    ).toBe("queued");
    await runtime.close();
  });

  it("shares the notification cap: broadcast stops first, then direct, digests last", async () => {
    const { runtime, world, clock } = await setup();
    const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
    const send = (n: number, priority: NotificationEmailPriority) =>
      queueSchoolEmail(runtime.db, world.schoolB.id, email(n), clock, "notifications", priority);
    const broadcastLimit = notificationCapLimit(cap, "broadcast");
    const directLimit = notificationCapLimit(cap, "direct");
    expect([broadcastLimit, directLimit, notificationCapLimit(cap, "digest")]).toEqual([
      300, 450, 500,
    ]);
    let n = 0;
    while (n < broadcastLimit) expect(await send(n++, "broadcast")).toBe("queued");
    // Broadcast mail (new posts, likes) stops at its share…
    expect(await send(n++, "broadcast")).toBe("skipped");
    expect(await send(n++, "broadcast")).toBe("skipped");
    // …while mail about the recipient and digests still go.
    expect(await notificationCapRemaining(runtime.db, world.schoolB.id, "broadcast", clock.now())).toBe(0);
    expect(await notificationCapRemaining(runtime.db, world.schoolB.id, "direct", clock.now())).toBe(150);
    let sent = broadcastLimit;
    while (sent < directLimit) {
      expect(await send(n++, "direct")).toBe("queued");
      sent += 1;
    }
    expect(await send(n++, "direct")).toBe("skipped");
    // Digests have the last share to themselves.
    while (sent < cap) {
      expect(await send(n++, "digest")).toBe("queued");
      sent += 1;
    }
    expect(await send(n++, "digest")).toBe("skipped");
    expect(await send(n++, "broadcast")).toBe("skipped");
    // Held below the cap is "throttled"; at the cap, "skipped".
    expect(await heldMailToday(runtime.db, world.schoolB.id, clock.now())).toEqual({
      skipped: 2,
      throttled: 3,
      deferred: 0,
      expired: 0,
    });
    const [notice] = await runtime.db
      .select()
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.schoolId, world.schoolB.id),
          eq(schema.notifications.type, MAIL_LIMIT_NOTIFICATION_TYPE),
        ),
      );
    expect(notice!.body).toContain("3 emails about new posts and likes weren't sent");
    expect(notice!.body).toContain("2 emails about community activity weren't sent");
    expect(notice!.body).toStartWith("Your school reached today's email limit");
    await runtime.close();
  });

  it("keeps the held-mail notice's count right as more mail is held, in one batch or many", async () => {
    const { runtime, world, clock } = await setup();
    const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
    await runtime.db.insert(schema.rateLimitEvents).values(
      Array.from({ length: cap }, () => ({
        id: uuidv7(clock),
        schoolId: world.schoolB.id,
        userId: "system",
        scope: "platform_mail",
        action: "notifications",
        subjectId: world.schoolB.id,
        fingerprint: null,
        createdAt: clock.now(),
      })),
    );
    await queueSchoolEmail(runtime.db, world.schoolB.id, email(0), clock, "notifications");
    await queueSchoolEmails(
      runtime.db,
      world.schoolB.id,
      Array.from({ length: 40 }, (_, i) => email(i + 1)),
      clock,
      "notifications",
    );
    const notices = await runtime.db
      .select()
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.schoolId, world.schoolB.id),
          eq(schema.notifications.type, MAIL_LIMIT_NOTIFICATION_TYPE),
        ),
      );
    expect(notices.length).toBeGreaterThan(0);
    for (const notice of notices) {
      expect(notice.body).toContain("41 emails about community activity weren't sent");
    }
    // The owners' email goes out once, when the first email is held, so it
    // gives no count that would soon be wrong.
    const staff = (await jobs(runtime, world.schoolB.id)).filter(
      (job) => (job.payload as { stream: string }).stream === "staff",
    );
    expect(staff).toHaveLength(notices.length);
    for (const job of staff) {
      const payload = job.payload as { text: string; html: string };
      expect(payload.text).not.toMatch(/\d+ emails?/);
      expect(payload.text).toContain("up-to-date count");
    }
    await runtime.close();
  });

  it("holds transactional mail over the cap until the next UTC day", async () => {
    const { runtime, world, clock } = await setup();
    const cap = PLATFORM_MAIL_DAILY_CAPS.transactional.trial;
    for (let n = 0; n < cap; n += 1) {
      await queueSchoolEmail(runtime.db, world.schoolB.id, email(n), clock);
    }
    expect(await queueSchoolEmail(runtime.db, world.schoolB.id, email(cap), clock)).toBe(
      "deferred",
    );
    const deferred = (await jobs(runtime, world.schoolB.id)).find(
      (job) => (job.payload as { to: string }).to === `learner${cap}@example.com`,
    );
    expect(deferred!.nextAttemptAt).toEqual(new Date("2026-03-02T00:00:00.000Z"));
    await runtime.close();
  });

  it("gives a paid school the larger cap of its plan", async () => {
    const { runtime, world, clock } = await setup();
    await runtime.db
      .update(schema.schools)
      .set({ lastPlan: { kind: "paid", plan: "business", status: "active" } })
      .where(eq(schema.schools.id, world.schoolA.id));
    for (let n = 0; n < PLATFORM_MAIL_DAILY_CAPS.notifications.trial + 5; n += 1) {
      expect(
        await queueSchoolEmail(runtime.db, world.schoolA.id, email(n), clock, "notifications"),
      ).toBe("queued");
    }
    await runtime.close();
  });
});

describe("mail the daily cap holds back", () => {
  const capTransactional = async (
    runtime: Awaited<ReturnType<typeof setup>>["runtime"],
    schoolId: string,
    clock: { now(): Date },
  ) => {
    const cap = PLATFORM_MAIL_DAILY_CAPS.transactional.trial;
    await runtime.db.insert(schema.rateLimitEvents).values(
      Array.from({ length: cap }, () => ({
        id: uuidv7(clock),
        schoolId,
        userId: "system",
        scope: "platform_mail",
        action: "transactional",
        subjectId: schoolId,
        fingerprint: null,
        createdAt: clock.now(),
      })),
    );
  };
  const reminder = (startsAt: Date) => ({
    ...email(1),
    subject: "Starts in 1 hour",
    idempotencyKey: `event-reminder:evt_1:1h:acc_1:${startsAt.getTime()}`,
  });

  it("reads an email's expiry from its own field, else an event reminder's key", () => {
    const at = new Date("2026-03-01T12:00:00.000Z");
    expect(emailExpiry({ expiresAt: at.toISOString() })).toEqual(at);
    expect(emailExpiry({ idempotencyKey: `event-reminder:evt:24h:acc:${at.getTime()}` })).toEqual(at);
    expect(emailExpiry({ idempotencyKey: "event-cancelled:evt:acc" })).toBeNull();
    expect(emailExpiry({ idempotencyKey: "test:1" })).toBeNull();
  });

  it("drops a reminder the cap would only deliver after its event started", async () => {
    const { runtime, world, clock } = await setup();
    await capTransactional(runtime, world.schoolB.id, clock);
    // 11:00 today: deferring to tomorrow would be too late.
    const today = new Date("2026-03-01T11:00:00.000Z");
    expect(await queueSchoolEmail(runtime.db, world.schoolB.id, reminder(today), clock)).toBe(
      "skipped",
    );
    // A cancellation with an explicit expiry is dropped the same way.
    expect(
      await queueSchoolEmail(
        runtime.db,
        world.schoolB.id,
        { ...email(2), idempotencyKey: "event-cancelled:evt_1:acc_1", expiresAt: today },
        clock,
      ),
    ).toBe("skipped");
    // An event later than tomorrow's reset still gets its reminder, a day late.
    const later = new Date("2026-03-03T11:00:00.000Z");
    expect(await queueSchoolEmail(runtime.db, world.schoolB.id, reminder(later), clock)).toBe(
      "deferred",
    );
    const queued = (await jobs(runtime, world.schoolB.id)).filter(
      (job) => (job.payload as { stream: string }).stream === "transactional",
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toMatchObject({ expiresAt: later.toISOString() });
    expect(await heldMailToday(runtime.db, world.schoolB.id, clock.now())).toEqual({
      skipped: 0,
      throttled: 0,
      deferred: 1,
      expired: 2,
    });
    await runtime.close();
  });

  it("never queues mail that is already too late, cap or not", async () => {
    const { runtime, world, clock } = await setup();
    const past = new Date(NOW.getTime() - 60_000);
    expect(await queueSchoolEmail(runtime.db, world.schoolA.id, reminder(past), clock)).toBe(
      "skipped",
    );
    expect(await jobs(runtime, world.schoolA.id)).toEqual([]);
    await runtime.close();
  });

  it("drops a queued email whose expiry passed before the worker got to it", async () => {
    const { runtime, world, clock } = await setup();
    const startsAt = new Date(NOW.getTime() + 60 * 60_000);
    await queueSchoolEmail(runtime.db, world.schoolA.id, reminder(startsAt), clock);
    clock.set(new Date(startsAt.getTime() + 1));
    const sent: string[] = [];
    expect(
      await processNextSystemEmailJob(runtime.db, clock, runtime.logger, async (message) => {
        sent.push(message.to);
        return "console";
      }),
    ).toBe(true);
    expect(sent).toEqual([]);
    const [job] = await jobs(runtime, world.schoolA.id);
    expect(job).toMatchObject({ status: "done", lastError: "expired" });
    await runtime.close();
  });

  it("never holds back sign-in codes, even with every cap used up", async () => {
    const { runtime, world, clock } = await setup();
    await capTransactional(runtime, world.schoolB.id, clock);
    for (let n = 0; n < PLATFORM_MAIL_DAILY_CAPS.notifications.trial; n += 1) {
      await queueSchoolEmail(runtime.db, world.schoolB.id, email(n), clock, "notifications");
    }
    for (let n = 0; n < 3; n += 1) {
      expect(
        await queueSchoolEmail(runtime.db, world.schoolB.id, email(n), clock, "sign_in"),
      ).toBe("queued");
    }
    const signIn = (await jobs(runtime, world.schoolB.id)).filter(
      (job) => (job.payload as { stream: string }).stream === "sign_in",
    );
    expect(signIn.map((job) => job.nextAttemptAt)).toEqual([NOW, NOW, NOW]);
    await runtime.close();
  });

  it("tells the school's owner once a day, keeping the day's counts current", async () => {
    const { runtime, world, clock } = await setup();
    const cap = PLATFORM_MAIL_DAILY_CAPS.notifications.trial;
    await runtime.db.insert(schema.rateLimitEvents).values(
      Array.from({ length: cap }, () => ({
        id: uuidv7(clock),
        schoolId: world.schoolB.id,
        userId: "system",
        scope: "platform_mail",
        action: "notifications",
        subjectId: world.schoolB.id,
        fingerprint: null,
        createdAt: clock.now(),
      })),
    );
    await capTransactional(runtime, world.schoolB.id, clock);
    for (let n = 0; n < 3; n += 1) {
      await queueSchoolEmail(runtime.db, world.schoolB.id, email(n), clock, "notifications");
    }
    await queueSchoolEmail(runtime.db, world.schoolB.id, email(9), clock);
    const notices = await runtime.db
      .select()
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.schoolId, world.schoolB.id),
          eq(schema.notifications.type, MAIL_LIMIT_NOTIFICATION_TYPE),
        ),
      );
    const owners = await runtime.db
      .select()
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.schoolId, world.schoolB.id),
          eq(schema.memberships.isOwner, true),
        ),
      );
    expect(notices).toHaveLength(owners.length);
    expect(notices[0]!.href).toBe("/account/billing");
    expect(notices[0]!.body).toBe(
      heldMailNoticeBody({ skipped: 3, throttled: 0, deferred: 1, expired: 0 }),
    );
    expect(notices[0]!.body).toContain("3 emails about community activity weren't sent");
    expect(notices[0]!.body).toContain("1 email will go out tomorrow");
    // One staff email per owner, the first time only.
    const staff = (await jobs(runtime, world.schoolB.id)).filter(
      (job) => (job.payload as { stream: string }).stream === "staff",
    );
    expect(staff).toHaveLength(owners.length);
    // A new UTC day starts a new notice.
    clock.set(new Date("2026-03-02T09:00:00.000Z"));
    expect(await heldMailToday(runtime.db, world.schoolB.id, clock.now())).toEqual({
      skipped: 0,
      throttled: 0,
      deferred: 0,
      expired: 0,
    });
    await runtime.close();
  });
});

describe("platformMailTier", () => {
  it("caps anything not known to be paid at the smallest tier", () => {
    expect(platformMailTier(null)).toBe("trial");
    expect(platformMailTier({ kind: "unknown" })).toBe("trial");
    expect(platformMailTier({ kind: "none", reason: "expired" })).toBe("trial");
    expect(platformMailTier({ kind: "paid", plan: "pro" })).toBe("pro");
    expect(platformMailTier({ kind: "oss" })).toBeNull();
  });

  it("is uncapped on a self-hosted deployment", () => {
    process.env.BILLING_MODE = "oss";
    expect(platformMailTier(null)).toBeNull();
  });
});

describe("platformTeamApiKey", () => {
  it("uses the stream's own team, else the single platform team", () => {
    const env = {
      SENDLIT_PLATFORM_TEAM_API_KEY: "shared",
      SENDLIT_PLATFORM_SIGN_IN_TEAM_API_KEY: "sign-in",
    };
    expect(platformTeamApiKey(env, "sign_in")).toBe("sign-in");
    expect(platformTeamApiKey(env, "notifications")).toBe("shared");
    expect(platformTeamApiKey({}, "staff")).toBeUndefined();
  });
});

describe("schoolSiteUrl", () => {
  it("links a trial's mail to its platform subdomain, and a paid school's to its custom domain (S31)", async () => {
    const { runtime, world, clock } = await setup();
    await runtime.db.insert(schema.schoolHosts).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      hostname: "learn.example.org",
      kind: "custom",
      verificationStatus: "verified",
      isPrimary: true,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    } as typeof schema.schoolHosts.$inferInsert);
    expect(await schoolSiteUrl(runtime.db, world.schoolA.id)).not.toContain("learn.example.org");
    await runtime.db
      .update(schema.schools)
      .set({ lastPlan: { kind: "paid", plan: "pro", status: "active" } })
      .where(eq(schema.schools.id, world.schoolA.id));
    expect(await schoolSiteUrl(runtime.db, world.schoolA.id)).toContain("learn.example.org");
    await runtime.close();
  });
});

describe("assertTriggeredMailAllowed", () => {
  const send = (
    runtime: Awaited<ReturnType<typeof setup>>["runtime"],
    clock: ReturnType<typeof freezeRuntimeClock>,
    schoolId: string,
    to: string,
    clientIp: string | null,
  ) =>
    assertTriggeredMailAllowed(
      runtime.db,
      { schoolId, kind: "lead_magnet", email: to, clientIp },
      clock,
    );

  it("limits one address per school", async () => {
    const { runtime, world, clock } = await setup();
    const { limit } = TRIGGERED_MAIL_LIMITS.lead_magnet.addressPerSchool;
    for (let n = 0; n < limit; n += 1) {
      expect((await send(runtime, clock, world.schoolA.id, "target@example.com", `10.0.0.${n}`)).ok).toBe(true);
    }
    expect((await send(runtime, clock, world.schoolA.id, "Target@Example.com", "10.0.1.1")).ok).toBe(false);
    await runtime.close();
  });

  it("says how long until the oldest counted email leaves the window", async () => {
    const { runtime, world, clock } = await setup();
    const { limit } = TRIGGERED_MAIL_LIMITS.lead_magnet.addressPerSchool;
    for (let n = 0; n < limit; n += 1) {
      await send(runtime, clock, world.schoolA.id, "wait@example.com", `10.0.2.${n}`);
    }
    const full = await send(runtime, clock, world.schoolA.id, "wait@example.com", "10.0.3.1");
    expect(full).toMatchObject({
      ok: false,
      error: { safeDetails: { reason: "lead_magnet_limit", retryAfterSeconds: 24 * 3600 } },
    });
    // Once the oldest one is 23 hours old, an hour is left.
    const [oldest] = await runtime.db
      .select({ id: schema.rateLimitEvents.id })
      .from(schema.rateLimitEvents)
      .where(eq(schema.rateLimitEvents.subjectId, "wait@example.com"))
      .limit(1);
    await runtime.db
      .update(schema.rateLimitEvents)
      .set({ createdAt: new Date(NOW.getTime() - 23 * 3_600_000) })
      .where(eq(schema.rateLimitEvents.id, oldest!.id));
    expect(await send(runtime, clock, world.schoolA.id, "wait@example.com", "10.0.3.2")).toMatchObject({
      ok: false,
      error: { safeDetails: { reason: "lead_magnet_limit", retryAfterSeconds: 3600 } },
    });
    await runtime.close();
  });

  it("limits one address across every school, so it can't be flooded from many (S28)", async () => {
    const { runtime, world, clock } = await setup();
    const limits = TRIGGERED_MAIL_LIMITS.lead_magnet;
    // Enough schools that no one school reaches its own per-address limit.
    const schoolIds = [world.schoolA.id, world.schoolB.id];
    for (let n = 0; schoolIds.length * limits.addressPerSchool.limit <= limits.addressPlatform.limit; n += 1) {
      const created = await createSchool(
        runtime.db,
        {
          name: `Extra School ${n}`,
          subdomain: `extra-school-${n}`,
          locale: "en",
          currency: "USD",
          principalId: world.owner.id,
          requestId: `extra-${n}`,
        },
        clock,
      );
      if (!created.ok) throw new Error("school_creation_failed");
      const [row] = await runtime.db
        .select({ id: schema.schools.id })
        .from(schema.schools)
        .where(eq(schema.schools.publicId, created.value.id));
      schoolIds.push(row!.id);
    }
    for (let n = 0; n < limits.addressPlatform.limit; n += 1) {
      const result = await send(runtime, clock, schoolIds[n % schoolIds.length]!, "victim@example.com", `10.1.0.${n}`);
      expect(result.ok).toBe(true);
    }
    const next = schoolIds[limits.addressPlatform.limit % schoolIds.length]!;
    expect((await send(runtime, clock, next, "victim@example.com", "10.2.0.1")).ok).toBe(false);
    // Another address from the same school is still fine.
    expect((await send(runtime, clock, next, "someone-else@example.com", "10.2.0.2")).ok).toBe(true);
    await runtime.close();
  });

  it("limits one IP across addresses", async () => {
    const { runtime, world, clock } = await setup();
    const { limit } = TRIGGERED_MAIL_LIMITS.lead_magnet.ip;
    for (let n = 0; n < limit; n += 1) {
      await send(runtime, clock, n % 2 ? world.schoolA.id : world.schoolB.id, `a${n}@example.com`, "203.0.113.9");
    }
    expect((await send(runtime, clock, world.schoolA.id, "fresh@example.com", "203.0.113.9")).ok).toBe(false);
    expect((await send(runtime, clock, world.schoolA.id, "fresh@example.com", "203.0.113.10")).ok).toBe(true);
    await runtime.close();
  });
});

describe("sign-in code limits", () => {
  const limits = TRIGGERED_MAIL_LIMITS.sign_in_code;

  async function codes() {
    const { runtime, world, clock } = await setup();
    const ask = async (email: string, clientIp: string, schoolId = world.schoolA.id) =>
      (
        await assertTriggeredMailAllowed(
          runtime.db,
          { schoolId, kind: "sign_in_code", email, clientIp },
          clock,
        )
      ).ok;
    return { runtime, world, clock, ask };
  }

  it("still sends codes to existing learners when new addresses used up the school's limit", async () => {
    const { runtime, ask } = await codes();
    for (let n = 0; n < limits.school.limit; n += 1) {
      expect(await ask(`new${n}@example.com`, `10.0.${n}.1`)).toBe(true);
    }
    expect(await ask("one-more@example.com", "10.1.0.1")).toBe(false);
    expect(await ask("member@example.com", "10.1.0.2")).toBe(true);
    await runtime.close();
  });

  it("limits one address, and one requester of it", async () => {
    const { runtime, ask } = await codes();
    for (let n = 0; n < limits.addressPerSchool.limit; n += 1) {
      expect(await ask("member@example.com", "10.0.0.1")).toBe(true);
    }
    expect(await ask("member@example.com", "10.0.0.1")).toBe(false);
    // Someone else asking doesn't use up the learner's own requests.
    expect(await ask("member@example.com", "10.0.0.2")).toBe(true);
    // All requests together stay limited.
    for (let n = 0; n < limits.addressPlatform.limit; n += 1) {
      await ask("member@example.com", `10.0.1.${n}`);
    }
    expect(await ask("member@example.com", "10.0.2.1")).toBe(false);
    await runtime.close();
  });

  it("keeps room for a learner where they signed in before", async () => {
    const { runtime, world, clock, ask } = await codes();
    const email = "member@example.com";
    await rememberSignInAddress(
      runtime.db,
      { schoolId: world.schoolA.id, email, clientIp: "192.0.2.7" },
      clock,
    );
    for (let n = 0; n < limits.addressPlatform.limit; n += 1) {
      expect(await ask(email, `10.0.1.${n}`)).toBe(true);
    }
    expect(await ask(email, "10.0.2.1")).toBe(false);
    for (let n = 0; n < limits.addressPerSchool.limit; n += 1) {
      expect(await ask(email, "192.0.2.7")).toBe(true);
    }
    expect(await ask(email, "192.0.2.7")).toBe(false);
    // Only for the address and school they signed in to.
    expect(await ask(email, "192.0.2.7", world.schoolB.id)).toBe(false);
    await runtime.close();
  });
});
