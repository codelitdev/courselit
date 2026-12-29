import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import {
  queueSendLitContactSync,
  setContactMarketingSubscription,
} from "./contacts.js";
import * as schema from "./db/schema/index.js";
import {
  processNextIntegrationJob,
  processNextPlatformJob,
  requeueStaleJobs,
  runWithHeartbeat,
  type SendLitOperations,
  startIntegrationWorker,
} from "./integration-provisioning.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { SendLitApiError, type SendLitContact } from "./sendlit-client.js";
import { jsonResponse } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

setDefaultTimeout(30_000);

const START = new Date("2026-03-01T10:00:00.000Z");
const MINUTE = 60_000;
const config = { server: "http://sendlit.test", provisioningApiKey: "dummy" };
const jobs = schema.integrationOutboxJobs;
type Job = typeof jobs.$inferSelect;

let at = START;
const clock = { now: () => at };
const forward = (ms: number) => {
  at = new Date(at.getTime() + ms);
};

let runtime: Runtime;
let world: SeededWorld;
let accountId: string;

beforeEach(async () => {
  at = START;
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  world = await seedWorld(runtime, clock);
  await runtime.db.delete(jobs);
  await runtime.db.insert(schema.schoolIntegrations).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    provider: "sendlit",
    server: config.server,
    externalId: world.schoolA.publicId,
    remoteTeamId: "team_a",
    encryptedTeamKey: encryptIntegrationSecret("team_key"),
    status: "ready",
    createdAt: at,
    updatedAt: at,
  });
  const [account] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.schoolId, world.schoolA.id))
    .limit(1);
  accountId = account!.id;
});

const originalFetch = globalThis.fetch;
const originalServer = process.env.SENDLIT_SERVER;
afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalServer === undefined) delete process.env.SENDLIT_SERVER;
  else process.env.SENDLIT_SERVER = originalServer;
  await runtime.close();
});

/** A mailing service holding one contact. `before` runs ahead of each update. */
function mailingService(before: () => Promise<void> | void = () => {}) {
  const contact = {
    contactId: "contact_1",
    email: "",
    subscribed: false,
    tags: [],
    customFields: {},
  } as unknown as SendLitContact;
  const choices: boolean[] = [];
  const operations = {
    getContact: async () => contact,
    listContacts: async () => ({ items: [], total: 0 }),
    createContact: async (_key: string, input: { subscribed?: boolean }) => {
      contact.subscribed = input.subscribed === true;
      return contact;
    },
    updateContact: async (
      _key: string,
      _id: string,
      input: { subscribed?: boolean; tags?: string[] },
    ) => {
      await before();
      if (input.subscribed !== undefined) {
        contact.subscribed = input.subscribed;
        choices.push(input.subscribed);
      }
      if (input.tags) contact.tags = input.tags;
      return contact;
    },
  } as unknown as SendLitOperations;
  return { contact, choices, operations };
}

const run = (operations: SendLitOperations) =>
  processNextIntegrationJob(runtime.db, clock, runtime.logger, operations, config);

const linkContact = () =>
  runtime.db
    .update(schema.schoolAccounts)
    .set({ sendlitContactId: "contact_1", contactActivatedAt: at })
    .where(eq(schema.schoolAccounts.id, accountId));

const queueSync = (choice: { subscribed?: boolean; tags?: string[] } = {}) =>
  queueSendLitContactSync(runtime.db, {
    schoolId: world.schoolA.id,
    schoolAccountId: accountId,
    ensureSubscribed: choice.subscribed === true,
    ...choice,
    reason: "test",
    clock,
  });

const allJobs = () => runtime.db.select().from(jobs).orderBy(jobs.createdAt, jobs.id);

/** The contact's syncs: done, then pending, then processing. */
const syncsByStatus = async () =>
  (await allJobs()).sort((a, b) => a.status.localeCompare(b.status));

/** Leaves the waiting sync as a worker that died while running it would. */
async function abandonWaitingSync(): Promise<Job> {
  const [job] = await runtime.db
    .update(jobs)
    .set({ status: "processing", updatedAt: at })
    .where(and(eq(jobs.type, "sync_sendlit_contact"), eq(jobs.status, "pending")))
    .returning();
  return job!;
}

async function addJob(values: Partial<typeof jobs.$inferInsert>): Promise<Job> {
  const [job] = await runtime.db
    .insert(jobs)
    .values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      provider: "sendlit",
      type: "send_school_email",
      payload: {},
      status: "pending",
      attempts: 0,
      revision: 1,
      nextAttemptAt: at,
      createdAt: at,
      updatedAt: at,
      ...values,
    })
    .returning();
  return job!;
}

describe("a contact sync that fails while a newer one waits", () => {
  it("hands its changes to the newer one, whose choices win", async () => {
    await linkContact();
    await queueSync({ subscribed: true, tags: ["vip"] });
    let queued = false;
    const failing = mailingService(async () => {
      if (!queued) {
        queued = true;
        await queueSync({ subscribed: false });
      }
      throw new SendLitApiError("down", 503, true);
    });
    expect(await run(failing.operations)).toBe(true);

    const [first, second] = await syncsByStatus();
    expect(first).toMatchObject({ status: "done", lastError: "merged" });
    expect(second).toMatchObject({
      status: "pending",
      payload: { subscribed: false, ensureSubscribed: false, tags: ["vip"] },
    });

    const service = mailingService();
    service.contact.subscribed = true;
    forward(MINUTE);
    while (await run(service.operations)) {}
    expect(service.contact).toMatchObject({ subscribed: false, tags: ["vip"] });
    expect(service.choices).toEqual([false]);
  });
});

describe("a change made while the contact's sync is claimed", () => {
  it("is queued as a sync of its own, never written to the running one", async () => {
    await linkContact();
    await queueSync({ subscribed: true });
    // Claimed after the change was read, before it is written.
    const claimsInBetween = new Proxy(runtime.db, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property !== "update")
          return typeof value === "function" ? value.bind(target) : value;
        return (table: typeof jobs) => ({
          set: (values: object) => ({
            where: (condition: never) => {
              const write = async () => {
                await abandonWaitingSync();
                return target.update(table).set(values).where(condition).returning();
              };
              return {
                returning: write,
                // biome-ignore lint/suspicious/noThenProperty: queries are awaited directly.
                then: (done: () => void, fail: () => void) => write().then(done, fail),
              };
            },
          }),
        });
      },
    });
    await queueSendLitContactSync(claimsInBetween, {
      schoolId: world.schoolA.id,
      schoolAccountId: accountId,
      ensureSubscribed: false,
      subscribed: false,
      reason: "test",
      clock,
    });
    const [waiting, running] = await syncsByStatus();
    expect(running).toMatchObject({
      status: "processing",
      payload: { subscribed: true },
    });
    expect(waiting).toMatchObject({
      status: "pending",
      payload: { subscribed: false },
    });
  });
});

describe("a choice that reached the mailing service directly", () => {
  it("is taken out of the waiting sync, and the rest is kept", async () => {
    await linkContact();
    globalThis.fetch = (async () =>
      jsonResponse({
        contactId: "contact_1",
        email: "a@example.com",
        subscribed: false,
        tags: [],
      })) as unknown as typeof fetch;
    const change = (input: { subscribed?: boolean; tags?: string[] }) =>
      setContactMarketingSubscription(runtime.db, {
        schoolId: world.schoolA.id,
        account: { id: accountId, sendlitContactId: "contact_1" },
        ...input,
        clock,
        config,
      });
    await runtime.db.delete(jobs);
    await addJob({
      type: "sync_sendlit_contact",
      payload: {
        schoolAccountId: accountId,
        subscribed: true,
        ensureSubscribed: true,
        consent: { source: "checkout" },
        tags: ["vip"],
        reason: "checkout",
      },
    });

    expect((await change({ subscribed: false })).ok).toBe(true);
    let [job] = await allJobs();
    expect(job!.payload).toEqual({
      schoolAccountId: accountId,
      tags: ["vip"],
      reason: "checkout",
    });

    // The same for one that is running: it is queued again when it fails.
    await runtime.db.update(jobs).set({
      status: "processing",
      payload: { schoolAccountId: accountId, subscribed: true, tags: ["vip"] },
    });
    expect((await change({ subscribed: false })).ok).toBe(true);
    [job] = await allJobs();
    expect(job!.payload).toEqual({ schoolAccountId: accountId, tags: ["vip"] });

    // A tag change leaves the subscription alone.
    await runtime.db
      .update(jobs)
      .set({
        payload: { schoolAccountId: accountId, subscribed: false, tags: ["vip"] },
      });
    expect((await change({ tags: ["new"] })).ok).toBe(true);
    [job] = await allJobs();
    expect(job!.payload).toEqual({ schoolAccountId: accountId, subscribed: false });
  });
});

describe("requeueStaleJobs", () => {
  it("recovers every abandoned job, merging a sync into the newer one", async () => {
    await linkContact();
    await queueSync({ subscribed: true });
    await abandonWaitingSync();
    const email = await addJob({ status: "processing" });
    forward(MINUTE);
    await queueSync({ subscribed: false });

    forward(10 * MINUTE);
    expect(await requeueStaleJobs(runtime.db, at)).toBe(0);
    forward(10 * MINUTE);
    expect(await requeueStaleJobs(runtime.db, at)).toBe(2);

    const all = await allJobs();
    expect(all.find((job) => job.id === email.id)).toMatchObject({ status: "pending" });
    const syncs = all.filter((job) => job.type === "sync_sendlit_contact");
    expect(syncs.map((job) => job.status).sort()).toEqual(["done", "pending"]);
    expect(syncs.find((job) => job.status === "pending")!.payload).toMatchObject({
      subscribed: false,
    });
  });

  it("never subscribes someone again after a later opt-out was sent", async () => {
    await queueSync({ subscribed: true, tags: ["vip"] });
    await abandonWaitingSync();
    forward(20 * MINUTE);
    // The opt-out went out in a sync of its own and is finished.
    await addJob({
      type: "sync_sendlit_contact",
      status: "done",
      payload: { schoolAccountId: accountId, subscribed: false },
    });
    expect(await requeueStaleJobs(runtime.db, at)).toBe(1);
    const [recovered] = await allJobs();
    expect(recovered!.status).toBe("pending");
    expect(recovered!.payload.subscribed).toBeUndefined();
    expect(recovered!.payload.ensureSubscribed).toBeUndefined();
    expect(recovered!.payload.tags).toEqual(["vip"]);
  });

  it("drops an old opt-in for a contact who may have unsubscribed by email", async () => {
    await linkContact();
    await queueSync({ subscribed: true });
    await abandonWaitingSync();
    forward(20 * MINUTE);
    await requeueStaleJobs(runtime.db, at);
    const service = mailingService();
    while (await run(service.operations)) {}
    expect(service.choices).toEqual([]);
    expect((await allJobs()).map((job) => job.status)).toEqual(["done"]);
  });

  it("keeps the opt-in of someone who isn't a contact yet, and any opt-out", async () => {
    await queueSync({ subscribed: true });
    await abandonWaitingSync();
    forward(20 * MINUTE);
    await requeueStaleJobs(runtime.db, at);
    const service = mailingService();
    while (await run(service.operations)) {}
    expect(service.contact.subscribed).toBe(true);

    await queueSync({ subscribed: false });
    await abandonWaitingSync();
    forward(20 * MINUTE);
    await requeueStaleJobs(runtime.db, at);
    while (await run(service.operations)) {}
    expect(service.contact.subscribed).toBe(false);
  });

  it("leaves a long job alone while its worker is still running it", async () => {
    const job = await addJob({
      type: "import_sendlit_email_data",
      status: "processing",
    });
    let recovered = -1;
    await runWithHeartbeat(
      runtime.db,
      job,
      clock,
      async () => {
        forward(20 * MINUTE);
        await new Promise((resolve) => setTimeout(resolve, 100));
        recovered = await requeueStaleJobs(runtime.db, at);
      },
      5,
    );
    expect(recovered).toBe(0);
    forward(20 * MINUTE);
    expect(await requeueStaleJobs(runtime.db, at)).toBe(1);
  });
});

describe("a worker that lost its job to another", () => {
  it("can't finish it or put it back", async () => {
    for (const fails of [false, true]) {
      await runtime.db.delete(jobs);
      const job = await addJob({
        payload: { to: "a@example.com", subject: "Hi", html: "<p>Hi</p>" },
      });
      await run({
        ...mailingService().operations,
        sendEmail: (async () => {
          // Recovered and claimed by another worker meanwhile.
          const [held] = await runtime.db
            .select()
            .from(jobs)
            .where(eq(jobs.id, job.id));
          await runtime.db.update(jobs).set({ revision: held!.revision + 1 });
          if (fails) throw new SendLitApiError("down", 503, true);
        }) as unknown as SendLitOperations["sendEmail"],
      });
      const [after] = await allJobs();
      expect(after).toMatchObject({
        status: "processing",
        attempts: 0,
        lastError: null,
      });
    }
  });
});

describe("jobs for one contact", () => {
  it("wait for each other instead of running at once", async () => {
    await linkContact();
    const erasure = await addJob({
      type: "erase_sendlit_contact",
      status: "processing",
      payload: { schoolAccountId: accountId },
    });
    await queueSync({ tags: ["vip"] });
    const service = mailingService();
    await run(service.operations);
    expect(service.contact.tags).toEqual([]);
    const sync = (await allJobs()).find((job) => job.type === "sync_sendlit_contact");
    expect(sync).toMatchObject({ status: "pending", attempts: 1 });

    await runtime.db
      .update(jobs)
      .set({ status: "done" })
      .where(eq(jobs.id, erasure.id));
    forward(MINUTE);
    await run(service.operations);
    expect(service.contact.tags).toEqual(["vip"]);
  });
});

describe("deleting an erased learner's file", () => {
  const drain = async (type: Job["type"], failures: number) => {
    await runtime.db.delete(jobs);
    await addJob({ provider: "platform", type, payload: { mediaLitId: "file_1" } });
    for (let n = 0; n < failures; n += 1) {
      await processNextPlatformJob(runtime.db, clock, runtime.logger, async () => {
        throw new Error("medialit_request_failed_503");
      });
      forward(61 * MINUTE);
    }
    return (await allJobs())[0]!;
  };

  it("is retried until it works, unlike other platform jobs", async () => {
    expect(await drain("sync_plan_features", 12)).toMatchObject({ status: "failed" });
    expect(await drain("delete_media_asset", 12)).toMatchObject({
      status: "pending",
      attempts: 12,
    });
    await processNextPlatformJob(runtime.db, clock, runtime.logger, async () => {});
    expect((await allJobs())[0]).toMatchObject({ status: "done" });
  });
});

describe("startIntegrationWorker", () => {
  const until = async (condition: () => boolean | Promise<boolean>) => {
    for (let n = 0; n < 200 && !(await condition()); n += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  it("recovers abandoned jobs, and waits for the job in hand when stopped", async () => {
    process.env.SENDLIT_SERVER = config.server;
    await linkContact();
    await queueSync({ tags: ["vip"] });
    await abandonWaitingSync();
    forward(20 * MINUTE);

    let started = false;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = mailingService(async () => {
      started = true;
      await held;
    });
    const stop = startIntegrationWorker(runtime.db, clock, runtime.logger, {
      sendLitOperations: service.operations,
    });
    await until(() => started);
    expect(started).toBe(true);

    let stopped = false;
    const stopping = Promise.resolve(stop()).then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect((await allJobs()).map((job) => job.status)).toEqual(["done"]);
  });
});
