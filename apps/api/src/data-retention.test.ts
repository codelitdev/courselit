import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { eq, inArray } from "drizzle-orm";
import {
  COUNTER_RATE_LIMIT_SCOPES,
  DEFAULT_RETENTION_POLICY,
  runDataRetention,
} from "./data-retention.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-01T12:00:00.000Z");
const clock: Clock = { now: () => new Date(NOW) };
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

let runtime: Runtime;
let world: SeededWorld;
let schoolId: string;
let accountId: string;

beforeAll(async () => {
  runtime = await createPgliteRuntime({ clock, billingMode: "cloud" });
  world = await seedWorld(runtime, clock);
  schoolId = world.schoolA.id;
  const [account] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.schoolId, schoolId))
    .limit(1);
  accountId = account!.id;
});

afterAll(async () => {
  await runtime.close();
});

beforeEach(async () => {
  // Each test starts from no operational rows of its own kind.
  await runtime.db.delete(schema.notifications);
  await runtime.db.delete(schema.learnerNotificationDigestItems);
  await runtime.db.delete(schema.rateLimitEvents);
  await runtime.db.delete(schema.schoolLoginCodes);
});

async function addNotification(input: { createdAt: Date; readAt?: Date | null; title: string }) {
  const id = uuidv7(clock);
  await runtime.db.insert(schema.notifications).values({
    id,
    publicId: `ntf_${id.replace(/-/g, "")}`,
    schoolId,
    schoolAccountId: accountId,
    type: "community_comment",
    title: input.title,
    body: "",
    readAt: input.readAt ?? null,
    createdAt: input.createdAt,
  });
}

async function titlesLeft(): Promise<string[]> {
  const rows = await runtime.db
    .select({ title: schema.notifications.title })
    .from(schema.notifications);
  return rows.map((row) => row.title).sort();
}

async function addJob(input: {
  type: (typeof schema.integrationJobTypes)[number];
  status: "pending" | "processing" | "done" | "failed";
  updatedAt: Date;
  school?: string;
}) {
  const id = uuidv7(clock);
  await runtime.db.insert(schema.integrationOutboxJobs).values({
    id,
    schoolId: input.school ?? schoolId,
    provider: "system",
    type: input.type,
    payload: { marker: "retention-test" },
    status: input.status,
    attempts: 0,
    revision: 1,
    nextAttemptAt: input.updatedAt,
    createdAt: input.updatedAt,
    updatedAt: input.updatedAt,
  });
  return id;
}

async function addCounter(scope: string, createdAt: Date) {
  const id = uuidv7(clock);
  await runtime.db.insert(schema.rateLimitEvents).values({
    id,
    schoolId,
    userId: "system",
    scope,
    action: "test",
    subjectId: schoolId,
    fingerprint: null,
    createdAt,
  });
  return id;
}

describe("data retention", () => {
  it("deletes read notifications after 90 days and every notification after a year", async () => {
    await addNotification({ title: "read-100d", createdAt: daysAgo(100), readAt: daysAgo(99) });
    await addNotification({ title: "unread-100d", createdAt: daysAgo(100) });
    await addNotification({ title: "read-10d", createdAt: daysAgo(10), readAt: daysAgo(9) });
    await addNotification({ title: "unread-400d", createdAt: daysAgo(400) });
    await addNotification({ title: "unread-today", createdAt: daysAgo(0) });

    const deleted = await runDataRetention(runtime.db, clock);
    expect(deleted.read_notifications).toBe(1);
    expect(deleted.old_notifications).toBe(1);
    expect(await titlesLeft()).toEqual(["read-10d", "unread-100d", "unread-today"]);
  });

  it("deletes digest items 30 days after they went out, never waiting ones", async () => {
    const digestId = uuidv7(clock);
    const item = (title: string, createdAt: Date, digestedAt: Date | null) => ({
      id: uuidv7(clock),
      schoolId,
      schoolAccountId: accountId,
      notificationId: `ntf_${title}`,
      type: "community_comment",
      title,
      body: "",
      createdAt,
      digestId: digestedAt ? digestId : null,
      digestedAt,
      included: digestedAt ? true : null,
    });
    await runtime.db.insert(schema.learnerNotificationDigestItems).values([
      item("sent-40d", daysAgo(41), daysAgo(40)),
      item("sent-10d", daysAgo(11), daysAgo(10)),
      item("waiting-old", daysAgo(400), null),
    ]);

    const deleted = await runDataRetention(runtime.db, clock);
    expect(deleted.digested_notification_items).toBe(1);
    const left = await runtime.db
      .select({ title: schema.learnerNotificationDigestItems.title })
      .from(schema.learnerNotificationDigestItems);
    expect(left.map((row) => row.title).sort()).toEqual(["sent-10d", "waiting-old"]);
  });

  it("deletes finished jobs after 30 days but keeps pending, provisioning and failed erasure jobs", async () => {
    const gone = [
      await addJob({ type: "send_system_email", status: "done", updatedAt: daysAgo(31) }),
      await addJob({ type: "send_school_email", status: "failed", updatedAt: daysAgo(45) }),
      await addJob({ type: "erase_sendlit_contact", status: "done", updatedAt: daysAgo(45) }),
    ];
    const kept = [
      await addJob({ type: "send_system_email", status: "done", updatedAt: daysAgo(10) }),
      await addJob({ type: "send_system_email", status: "pending", updatedAt: daysAgo(90) }),
      await addJob({ type: "track_sendlit_event", status: "processing", updatedAt: daysAgo(90) }),
      await addJob({ type: "erase_sendlit_contact", status: "failed", updatedAt: daysAgo(90) }),
      await addJob({ type: "delete_media_asset", status: "failed", updatedAt: daysAgo(90) }),
    ];
    // School B's provisioning record, long finished.
    await runtime.db
      .delete(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.schoolId, world.schoolB.id));
    kept.push(
      await addJob({
        type: "provision_sendlit",
        status: "done",
        updatedAt: daysAgo(400),
        school: world.schoolB.id,
      }),
    );

    await runDataRetention(runtime.db, clock);
    const left = await runtime.db
      .select({ id: schema.integrationOutboxJobs.id })
      .from(schema.integrationOutboxJobs)
      .where(inArray(schema.integrationOutboxJobs.id, [...gone, ...kept]));
    expect(left.map((row) => row.id).sort()).toEqual([...kept].sort());
  });

  it("deletes counter rows after 7 days but never one-off notice markers", async () => {
    const oldCounter = await addCounter("triggered_mail", daysAgo(8));
    const oldCap = await addCounter("platform_mail", daysAgo(30));
    const freshCounter = await addCounter("platform_mail", daysAgo(2));
    const usageNotice = await addCounter("usage_notice", daysAgo(200));
    const lifecycleNotice = await addCounter("lifecycle_notice", daysAgo(200));
    const unknownScope = await addCounter("some_future_marker", daysAgo(200));

    const deleted = await runDataRetention(runtime.db, clock);
    expect(deleted.rate_limit_counters).toBe(2);
    const left = await runtime.db
      .select({ id: schema.rateLimitEvents.id })
      .from(schema.rateLimitEvents);
    expect(left.map((row) => row.id).sort()).toEqual(
      [freshCounter, usageNotice, lifecycleNotice, unknownScope].sort(),
    );
    expect(left.map((row) => row.id)).not.toContain(oldCounter);
    expect(left.map((row) => row.id)).not.toContain(oldCap);
    expect(COUNTER_RATE_LIMIT_SCOPES).not.toContain("usage_notice" as never);
    expect(COUNTER_RATE_LIMIT_SCOPES).not.toContain("lifecycle_notice" as never);
  });

  it("deletes sign-in codes a week after they expired", async () => {
    const code = (expiresAt: Date) => ({
      id: uuidv7(clock),
      schoolId,
      email: "learner@example.com",
      codeDigest: "digest",
      attempts: 0,
      expiresAt,
      consumedAt: null,
      createdAt: new Date(expiresAt.getTime() - 10 * 60 * 1000),
    });
    const stale = code(daysAgo(8));
    const recent = code(daysAgo(1));
    await runtime.db.insert(schema.schoolLoginCodes).values([stale, recent]);

    const deleted = await runDataRetention(runtime.db, clock);
    expect(deleted.expired_login_codes).toBe(1);
    const left = await runtime.db
      .select({ id: schema.schoolLoginCodes.id })
      .from(schema.schoolLoginCodes);
    expect(left.map((row) => row.id)).toEqual([recent.id]);
  });

  it("deletes in batches, stops a rule at its batch cap and finishes on the next pass", async () => {
    for (let i = 0; i < 7; i++) {
      await addNotification({ title: `old-${i}`, createdAt: daysAgo(500 + i) });
    }
    const policy = { batchSize: 2, maxBatchesPerRule: 2 };
    expect((await runDataRetention(runtime.db, clock, { policy })).old_notifications).toBe(4);
    expect(await titlesLeft()).toHaveLength(3);
    expect((await runDataRetention(runtime.db, clock, { policy })).old_notifications).toBe(3);
    expect(await titlesLeft()).toEqual([]);
  });

  it("is idempotent, and concurrent passes delete each row once", async () => {
    for (let i = 0; i < 25; i++) {
      await addNotification({ title: `old-${i}`, createdAt: daysAgo(400) });
    }
    await addNotification({ title: "keep", createdAt: daysAgo(1) });
    const policy = { batchSize: 4 };
    const passes = await Promise.all([
      runDataRetention(runtime.db, clock, { policy }),
      runDataRetention(runtime.db, clock, { policy }),
      runDataRetention(runtime.db, clock, { policy }),
    ]);
    const total = passes.reduce((sum, pass) => sum + (pass.old_notifications ?? 0), 0);
    expect(total).toBe(25);
    expect(await titlesLeft()).toEqual(["keep"]);
    expect(await runDataRetention(runtime.db, clock)).toEqual({});
  });

  it("documents its defaults", () => {
    expect(DEFAULT_RETENTION_POLICY).toMatchObject({
      readNotificationDays: 90,
      notificationDays: 365,
      digestItemDays: 30,
      finishedJobDays: 30,
      counterDays: 7,
      signInAddressDays: 90,
      expiredCredentialDays: 7,
    });
  });
});
